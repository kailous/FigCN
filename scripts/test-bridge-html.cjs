const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try {
 const p=await browser.newPage({viewport:{width:312,height:404}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{ window.EventSource=class {addEventListener(){} }; });
 await p.goto(pathToFileURL('mcp/plugin-bridge/ui.html').href);
 const result=await p.evaluate(()=>{
   const layers=measureHTML('<div style="display:flex;gap:20px;background:#fa0000;padding:12px"><p style="width:100px;margin:0">旗帜</p><span style="color:blue">China</span><script>window.bad=true</script><img src=x onerror="window.bad=true"></div>',400);
   return {layers,bad:window.bad,overflow:document.documentElement.scrollWidth>312,heading:document.querySelector('.hero-title').textContent};
 });
 assert.equal(result.bad,undefined);
 assert.ok(result.layers.some(l=>l.text==='旗帜'));
 assert.equal(result.layers[0].width,400);
 assert.equal(result.layers[1].fills[0].color.r,250/255);
 assert.equal(result.layers.find(l=>l.name==='span').x,132);
 assert.equal(result.overflow,false);
 assert.equal(result.heading,'FigCN Bridge 1.1.1');
 await p.addScriptTag({path:'scripts/capture-figcn-section.js'});
 const sample = await p.evaluate(()=>{
   const demo = document.createElement('div');
   demo.style.cssText='position:absolute;width:240px;height:90px;top:0;left:0';
   demo.innerHTML='<b>标题</b><input value="secret"/><span hidden>hidden content</span>';
   document.body.appendChild(demo);
   const data = captureFigcnSection(demo);
   demo.remove();
   return {html:data.html,layers:measureHTML(data.html,data.width)};
 });
 assert.equal(sample.layers[0].width,240);
 assert.ok(sample.layers.some(l=>l.text==='标题'));
 assert.ok(!sample.html.includes('secret') && !sample.html.includes('hidden content'));

 await p.goto(pathToFileURL('docs/mcp.html').href);
 assert.equal(await p.locator('details').count(),67);
 for (const width of [1280,390]) {
   await p.setViewportSize({width,height:800});
   await p.locator('input[type=search]').fill('figma_html_to_figma');
   assert.equal(await p.locator('details:visible').count(),1);
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 assert.deepEqual(errors,[]);
 console.log('Bridge size, HTML layout and inert script check, tool guide desktop/mobile search passed');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
