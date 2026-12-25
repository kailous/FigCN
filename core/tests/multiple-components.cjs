const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

test('multiple components from toolbar and more menu', async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const js = readFileSync(join(__dirname, '../src/enhance.js'), 'utf8');
  const source = js.slice(js.indexOf('    function dispatchFigmaAction'),
    js.indexOf('    function matchInspectorSelectors'));
  for (const pinned of [true, false]) {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="figcn-ui3-${pinned ? 'bar' : 'more-menu'}">
        <button id="action" aria-label="创建多个组件">创建多个组件</button>
      </div>
      <aside style="position:absolute;right:0">
        <button data-testid="component-actions">Component actions</button>
        <button data-testid="selection-actions-overflow-menu-button">More</button>
      </aside><output>0</output>`);
    await page.addScriptTag({ content: source });
    await page.evaluate(pinned => {
      const act = { figmaAction: { names: ['create-multiple-symbols'],
        menuLabels: ['创建多个组件', 'Create multiple components'] } };
      bindAction(document.querySelector('#action'), act, () => executeAction(act));
      document.querySelectorAll('aside button')[pinned ? 0 : 1].onpointerdown = e => {
        if (!e.buttons || !e.clientX || e.pointerType !== 'mouse') return;
        setTimeout(() => {
          const item = document.createElement('div');
          if (pinned) item.dataset.action = 'create-multiple-symbols';
          else item.role = 'menuitem';
          item.textContent = pinned ? 'Localized' : 'Create Multiple Components';
          item.onclick = () => document.querySelector('output').value++;
          document.body.append(item);
        }, 350);
      };
    }, pinned);
    await page.click('#action');
    await page.waitForFunction(() => document.querySelector('output').value !== '0', null, { timeout: 3000 });
    assert.equal(await page.textContent('output'), '1');
    await page.close();
  }
});
