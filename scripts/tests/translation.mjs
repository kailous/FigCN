import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const script = readFileSync(new URL('../../core/src/injection.js', import.meta.url), 'utf8');
async function inspect(body, path = '/design/private', session = 'test') {
  const { window } = new JSDOM(body, { url: 'https://www.figma.com' + path, runScripts: 'outside-only', pretendToBeVisual: true });
  const reports = [];
  const timers = [];
  window.setTimeout = fn => timers.push(fn);
  window.HTMLElement.prototype.getClientRects = () => [{}];
  window.fetch = async (url, options) => {
    assert.equal(url, '/__figcn__/ui');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.body, undefined);
    if (options.method === 'HEAD') return { headers: { get: () => session } };
    reports.push(options.headers['X-FigCN-UI']);
  };
  window.eval(script + '({}, "test");');
  for (let i = 0; i < 60 && timers.length; i++) {
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(timers.length, 0);
  assert.equal(window.document.body.innerHTML, body);
  window.close();
  return reports;
}
const zh = '<button aria-label="分享"></button><div role="tab">设计</div>';
assert.deepEqual(await inspect(zh), ['zh']);
assert.deepEqual(await inspect('<button>Share</button><div role="tab">Design</div>'), ['en']);
assert.deepEqual(await inspect('<button>分享</button><button>分享</button>'), ['unknown']);
assert.deepEqual(await inspect('<p>分享</p><div contenteditable="true">'+zh+'</div>'), ['unknown']);
assert.deepEqual(await inspect(zh, '/community/private'), []);
assert.deepEqual(await inspect(zh, '/design/private', 'stale'), []);
console.log('Translation UI checks passed');
