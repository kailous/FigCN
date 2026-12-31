const form=document.querySelector('form'), button=form.querySelector('button');
const result=document.querySelector('#result'), list=document.querySelector('#list');
const filter=document.querySelector('#filter');
let catalog={},revision=0,loaded=false;
function el(type,text) {
  const node=document.createElement(type);
  node.textContent=text;
  return node;
}
const refresh=document.querySelector('#refresh'), notice=document.querySelector('#notice');
function render(source=catalog){
  const query=filter.value.trim().toLowerCase();
  const table=el('table',''),head=table.createTHead().insertRow(),body=table.createTBody();
  for(const title of ['插件名称','中文简介','搜索关键词']) head.append(el('th',title));
  const entries=Object.entries(source);
  for(const [id,p] of entries){
    if (![p.name,p.zh,p.creator,p.shortZh,...p.keywords].some(v=>v.toLowerCase().includes(query))) continue;
    const row=body.insertRow(), title=el('a',p.zh+' ↗');
    title.href='https://www.figma.com/community/plugin/'+id;
    title.target='_blank';
    title.rel='noopener noreferrer';
    title.append(el('small',p.name+' · '+p.creator));
    row.insertCell().append(title);
    row.insertCell().textContent=p.shortZh;
    const tags=row.insertCell();
    tags.append(...p.keywords.map(k=>el('span',k)));
  }
  document.querySelector('#count').textContent=query?body.rows.length+' / '+entries.length:entries.length;
  if(body.rows.length) list.replaceChildren(table);
  else empty(query?'没有匹配的插件':'还没有已收录的插件');
}
function empty(text){
  const p=el('p',text);
  p.className='empty';
  list.replaceChildren(p);
}
filter.addEventListener('input',()=>render());
refresh.addEventListener('click',load);
async function load(){
  if(refresh.disabled)return;
  refresh.disabled=true;
  const controller=new AbortController();
  const deadline=setTimeout(()=>controller.abort(),12000);
  try {
    const r=await fetch('/api/plugins',{cache:'no-store',signal:controller.signal});
    if(!r.ok) throw Error();
    const next=Number(r.headers.get('X-FigCN-Revision'));
    if(!Number.isSafeInteger(next)||next<0) throw Error();
    const stale=r.headers.get('X-FigCN-Stale')==='1'||next<revision;
    if(!loaded||next>revision||(!next&&!revision)){
      const candidate=(await r.json()).plugins;
      if(!candidate || typeof candidate!=='object' || Array.isArray(candidate)) throw Error();
      for(const item of Object.values(candidate)){
        if(!Array.isArray(item?.keywords) || !item.keywords.length ||
          ![item.name,item.zh,item.creator,item.shortZh,...item.keywords].every(v=>typeof v==='string' && v.trim())) throw Error();
      }
      render(candidate);
      catalog=candidate;
      revision=next;
      loaded=true;
    }
    notice.textContent=stale?'暂时无法确认最新版本，当前显示上次可用的清单。':
      revision?'已载入词典第 '+revision+' 版':'';

  }catch{notice.textContent='读取失败，请刷新重试。';if(!Object.keys(catalog).length)empty('插件清单暂不可用')}finally{clearTimeout(deadline);refresh.disabled=false}
}
form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(button.disabled)return;
  button.disabled=true;
  result.dataset.state='';
  result.textContent='提交中…';
  try{
    const r=await fetch('/api/plugins',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'submit',link:form.elements.link.value.trim()})});
    const data=await r.json();
    result.dataset.state=r.ok?'ok':'error';
    result.textContent=r.ok?({queued:'已审核，正在等待 GitHub 发布。',published:'该插件已收录，可在下方查看。',rejected:'这条申请未通过审核。',withdrawn:'该词条已撤回。'}[data.state]||
      (data.duplicate?'已有相同申请，正在等待审核。':'提交成功，已加入待审核列表。')):data.error;
    if(r.ok) form.reset();
    if(data.state==='published')load();
  }catch{
    result.dataset.state='error';
    result.textContent='未能确认提交结果，请稍后重试。重复提交不会创建新申请。';
  }finally{button.disabled=false}
});
function refreshVisible(){
  if(!document.hidden)load();
}
window.addEventListener('focus',refreshVisible);
document.addEventListener('visibilitychange',refreshVisible);
setInterval(refreshVisible,30000);
load();
