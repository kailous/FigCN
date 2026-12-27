const {chromium} = require('playwright');
const {join} = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

test('refresh open font picker, keep index offline', async t => {
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let fonts = {aliases:{A:'旧字体'}};
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/rules.json') && fonts)
      return route.fulfill({json:{flags:{font_picker:true},rules:{fonts}}});
    if (path.startsWith('/design/')) return route.fulfill({contentType:'text/html',body:
      '<div class="font_picker" style="width:300px;height:360px"><input type="search"><div role="option">ShouShuti</div></div>'});
    return route.fulfill({status:503});
  });
  await page.goto('https://www.figma.com/design/test');
  await page.addScriptTag({path:join(__dirname,'../src/enhance.js')});
  await page.waitForSelector('[data-figcn-decorated]');
  const input = page.locator('input');
  await input.fill('手书体');
  const result = page.locator('.figcn-fs-zh');
  assert.equal(await result.count(),0);
  fonts = {aliases:{ShouShuti:'手书体'},pinyin:{ShouShuti:'shoushuti sst'}};
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh();
  assert.equal(await result.innerText(),'手书体');
  fonts = null;
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/rules.json')),refresh()]);
  for (const query of ['shoushuti','sst']) {
    await input.fill(query);
    assert.equal(await result.innerText(),'手书体');
  }
  await input.fill('');
  await page.locator('[role=option]').dispatchEvent('mouseenter');
  assert.equal(await page.locator('.figcn-tt-zh').innerText(),'手书体');
});
