const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright');
const script = readFileSync(join(__dirname, '../src/injection.js'), 'utf8');
const config = require('../../data/injection.json');

test('first paint uses Chinese relative times without editing comments or other formats', async t => {
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'en-US'});
  let enabled = true;
  await page.route('**/*', route => {
    if (route.request().url().endsWith('/__figcn__/injection.js')) {
      const data = structuredClone(config);
      data.rules.relative_time.enabled = enabled;
      return route.fulfill({contentType:'application/javascript',body:script+'('+JSON.stringify(data)+');'});
    }
    return route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':"script-src 'nonce-abc123' 'strict-dynamic'"},body:
      '<head><script nonce="abc123" src="/__figcn__/injection.js"></script>' +
      '<script nonce="abc123">window.relative = new Intl.RelativeTimeFormat("en-US",{style:"long"})</script></head>' +
      '<body><p contenteditable>3 hours ago</p></body>'});
  });
  await page.goto('https://www.figma.com/design/test');
  const values = () => page.evaluate(() => [
    relative.format(-3,'hour'), relative.format(-3,'day'), relative.format(-1,'minute'),
    relative.formatToParts(-3,'hour').map(p=>p.value).join(''),
    new Intl.RelativeTimeFormat('en',{style:'short'}).resolvedOptions().locale,
    new Intl.RelativeTimeFormat('fr').resolvedOptions().locale,
    document.querySelector('p').textContent, relative instanceof Intl.RelativeTimeFormat
  ]);
  assert.deepEqual(await values(),['3小时前','3天前','1分钟前','3小时前','en','fr','3 hours ago',true]);
  enabled = false;
  await page.reload();
  assert.equal((await values())[0],'3 hours ago');
});

test('visible editor controls report only a fixed language signal for the current session', async t => {
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const reports = [];
  await page.route('**/*', route => {
    const request = route.request();
    if (request.url().endsWith('/__figcn__/ui')) {
      if (request.method() === 'POST') reports.push(request);
      return route.fulfill({status:204,headers:{'X-FigCN-Session':'test'}});
    }
    return route.fulfill({contentType:'text/html',body:
      '<button aria-label="分享"></button><button hidden>原型</button>' +
      '<div contenteditable><button>评论</button></div>' +
      '<div role="tab">设计</div><script>' + script + '({}, "test");</script>'});
  });
  await page.goto('https://www.figma.com/design/private');
  await page.waitForResponse(res => res.request().method() === 'POST', {timeout:5000});
  assert.equal(reports.length,1);
  assert.equal(reports[0].headers()['x-figcn-ui'],'zh');
  assert.equal(reports[0].headers()['referer'],undefined);
  assert.equal(reports[0].postData(),null);
});
