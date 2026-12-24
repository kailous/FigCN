// Run with Node and Playwright (Chrome channel). No Figma account required.
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

test('only FigCN Bridge intercepts close, including when Figma reuses the same DOM', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const js = readFileSync(join(__dirname, '../src/enhance.js'), 'utf8');
  const start = js.indexOf('    let bridgeTucked =');
  const end = js.indexOf('    async function pollMcpHealth', start);
  await page.setContent(`
    <div id="figcn-plugin-bar"></div>
    <section style="width:400px">
      <div id="plugin" style="top:22px"><span>FigCN Bridge</span>
        <button aria-label="Close"><svg></svg></button><iframe></iframe></div>
      <div><span>Other</span><button aria-label="关闭"></button><iframe></iframe></div>
    </section>`);
  await page.addScriptTag({ content: js.slice(start, end) });
  await page.evaluate(async () => {
    const check = (ok, msg) => { if (!ok) throw Error(msg); };
    const win = document.querySelector('#plugin');
    const title = win.querySelector('span').firstChild;
    const [button, other] = document.querySelectorAll('button');
    const icon = button.firstElementChild;
    let closes = 0;
    document.addEventListener('click', () => closes++);
    bridgeTucked = false;
    syncBridgeWindowTuck();
    other.click();
    check(closes === 1 && !other.dataset.figcnTuckPatched, 'unrelated plugin intercepted');
    button.click();
    check(closes === 1 && win.dataset.figcnBridgeTucked === '1', 'Bridge did not tuck');
    title.data = 'Other';
    await Promise.resolve();
    check(!win.dataset.figcnBridgeTucked && button.ariaLabel === 'Close' &&
      button.firstElementChild === icon && !button.hasAttribute('title'), 'stale Bridge UI');
    button.click();
    check(closes === 2, 'native close not restored');
    title.data = 'FigCN Bridge';
    bridgeTucked = false;
    syncBridgeWindowTuck();
    title.data = 'Another';
    button.title = 'New plugin';
    button.click();
    check(closes === 3 && button.title === 'New plugin' && win.style.top === '22px' &&
      !win.dataset.figcnBridgeDocked, 'immediate reuse intercepted or overwritten');
    title.data = 'FigCN Bridge';
    syncBridgeWindowTuck();
    stopBridgePluginWindow();
    check(closes === 4, 'explicit Bridge stop blocked');
  });
});
