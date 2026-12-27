// Run with node --test and Playwright's Chrome channel.
const {chromium} = require('playwright');
const {join} = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const icon = '735098390272716381', assistant = '731310036968334777';
const entries = {
  [icon]: {name:'Iconify',zh:'图标库',creator:'Iconify',keywords:['开源图标'],
    tagline:'All popular open source icon sets in one plugin. Emojis too.',shortZh:'汇集热门开源图标集，也包含表情符号。'},
  [assistant]: {name:'Accessibility Assistant',zh:'无障碍助手',creator:'Microsoft',keywords:['无障碍'],
    tagline:'Add reader output and focus order to your layout',shortZh:'为布局添加屏幕阅读器朗读内容，并设置焦点顺序。'}
};

test('editor plugin search and information cards', async t => {
  const browser=await chromium.launch({channel:'chrome'});
  t.after(()=>browser.close());
  for(const platform of ['MacIntel','Win32']) {
    const page=await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    let plugins=entries, revision='1', calls=0;
    await page.addInitScript(platform=>{
      Object.defineProperty(navigator,'platform',{value:platform});
      const timeout=window.setTimeout;
      window.setTimeout=(cb,ms,...rest)=>timeout(cb,[5000,10000,20000,30000].includes(ms)?200:ms,...rest);
    },platform);
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.pathname.endsWith('/rules.json'))return route.fulfill({json:{flags:{plugin_search:true},rules:{}}});
      if(url.pathname.endsWith('/plugins.json')){
        calls++;
        if(revision===url.searchParams.get('v'))return route.fulfill({status:204});
        if(!plugins)return route.fulfill({status:503});
        return route.fulfill({json:{schema:1,plugins},headers:{'X-FigCN-Version':revision}});
      }
      if(url.pathname.startsWith('/design/'))return route.fulfill({contentType:'text/html; charset=utf-8',body:`
        <main><button><img src="https://s3-alpha-sig.figma.com/plugins/${icon}/icon"><span>Iconify</span><small>插件 4.8m 位用户</small></button></main>
        <aside><h2></h2><section><p></p><span></span><small>被 1.6k 位用户喜欢</small></section></aside>
        <div contenteditable="true"><h2>Iconify</h2><p>${entries[icon].tagline}</p><span>Iconify</span></div>
        <aside id="other"><img src="https://figma.com/plugins/999999999999999999/icon"><h2>Iconify</h2><p>${entries[icon].tagline}</p><span>Iconify</span></aside>
        <iframe srcdoc="<h2>Iconify</h2><p>${entries[icon].tagline}</p><span>Iconify</span>"></iframe>`});
      return route.fulfill({status:404});
    });
    await page.goto('https://www.figma.com/design/test');
    await page.addScriptTag({path:join(__dirname,'../src/enhance.js')});
    const waitText=(selector,text)=>page.waitForFunction(([s,v])=>document.querySelector(s).textContent.trim()===v,[selector,text]).catch(async e=>{console.log(calls,errors,await page.locator('body').innerText());throw e});
    await waitText('main span','图标库 · Iconify');
    for(const item of Object.values(entries)){
      await page.evaluate(item=>{
        const card=document.querySelector('aside');
        card.querySelector('h2').textContent=item.name;
        card.querySelector('p').textContent=item.tagline;
        card.querySelector('span').textContent=item.creator;
      },item);
      await waitText('aside h2',item.zh+' · '+item.name);
      await waitText('aside p',item.shortZh);
      assert.equal(await page.textContent('aside span'),item.creator);
    }
    assert.equal(await page.textContent('[contenteditable] h2'),'Iconify');
    assert.equal(await page.textContent('#other h2'),'Iconify');
    assert.equal(await page.frameLocator('iframe').locator('h2').textContent(),'Iconify');
    plugins=null; revision='2';
    const before=calls;
    await page.waitForTimeout(450);
    assert(calls>before);
    assert.equal(await page.textContent('main span'),'图标库 · Iconify');
    plugins={...entries,[icon]:{...entries[icon],zh:'图标搜索'}};
    await waitText('main span','图标搜索 · Iconify');
    plugins={}; revision='3';
    await waitText('main span','Iconify');
    await waitText('aside h2',entries[assistant].name);
    await waitText('aside p',entries[assistant].tagline);
    const shadow={name:'Shadow Factory - Beautiful Smooth Stacked Shadows for Real Depth',
      zh:'阴影工厂',creator:'bravesoft株式会社',tagline:'**Beautiful Smooth Stacked Shadows for Real Depth**',
      shortZh:'创建平滑叠加的精美阴影，呈现真实深度。'};
    await page.evaluate(item=>{
      document.querySelector('aside h2').textContent=item.name;
      document.querySelector('aside p').textContent=item.tagline.slice(2,-2);
      document.querySelector('aside span').textContent=item.creator;
    },shadow);
    plugins={'1572154114070473035':shadow}; revision='4';
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await waitText('aside h2',shadow.zh+' · '+shadow.name);
    await waitText('aside p',shadow.shortZh);
    for (const markup of [
      '<h2>'+shadow.name+'</h2><p>'+shadow.tagline+'</p><span>由 '+shadow.creator+' 和其他 1 人发布</span>',
      '<div role="tooltip"><h2>'+shadow.name+'</h2><p>'+shadow.tagline+'</p></div>',
      '<div><img src="https://figma.com/plugins/1572154114070473035/icon"><h2>'+shadow.name+'</h2><small>8k</small></div><p>'+shadow.tagline+'</p>'
    ]) {
      await page.locator('aside').first().evaluate((el,html)=>{el.innerHTML=html},markup);
      await waitText('aside p',shadow.shortZh);
    }
    const lottie={
      name:'LottieFiles - Discover, Create & Export Lottie animations',creator:'LottieFiles',
      zh:'Lottie 动画发现、创建与导出',tagline:'Animate Your Designs with Lottie Animations',
      shortZh:'使用 Lottie 动画为您的设计增添动态效果'
    };
    const card=page.locator('aside').first();
    const markup='<h2>LottieFiles - Discover, Create &amp; ...</h2><span>LottieFiles</span>'+
      '<p>Animate Your Designs with <strong>Lottie</strong> Animations</p>';
    await card.evaluate((el,html)=>{el.innerHTML=html},markup);
    plugins={'809860933081065308':{...lottie,tagline:'Your Figma prototype interactions now export as production-ready interactive animations.'}};
    revision='5';
    await page.waitForTimeout(400);
    assert.equal(await page.textContent('aside p'),lottie.tagline);
    plugins={'809860933081065308':lottie};revision='6';
    await waitText('aside p',lottie.shortZh);
    await waitText('aside h2',lottie.zh+' · '+lottie.name);
    assert.equal(await page.textContent('aside span'),lottie.creator);
    plugins={};revision='7';
    await waitText('aside p',lottie.tagline);
    assert.equal(await page.textContent('aside strong'),'Lottie');
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
