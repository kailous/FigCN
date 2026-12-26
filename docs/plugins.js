const form=document.querySelector('form'), button=form.querySelector('button');
const result=document.querySelector('#result'), list=document.querySelector('#list');
const filter=document.querySelector('#filter');
let catalog={};
function el(type,text) {
  const node=document.createElement(type);
  node.textContent=text;
  return node;
}
function render(){
  const query=filter.value.trim().toLowerCase();
  list.replaceChildren();
  for(const [id,p] of Object.entries(catalog)){
    if (![p.name,p.zh,...p.keywords].join(' ').toLowerCase().includes(query)) continue;
    const row=el('article',''), title=el('a',p.zh+' · '+p.name+' ↗');
    title.href='https://www.figma.com/community/plugin/'+id;
    title.target='_blank';
    title.rel='noopener noreferrer';
    row.append(title,el('p',p.shortZh),...p.keywords.map(k=>el('span',k)));
    list.append(row);
  }
  if(!list.childElementCount) empty(query?'没有匹配的词条':'还没有已发布的词条。审核通过后会在这里显示。');
}
function empty(text){
  const p=el('p',text);
  p.className='empty';
  list.replaceChildren(p);
}
filter.addEventListener('input',render);
async function load(){
  try {
    const r=await fetch('/api/plugins',{cache:'no-store'});
    if(!r.ok) throw Error();
    catalog=(await r.json()).plugins;
    document.querySelector('#count').textContent=Object.keys(catalog).length;
    render();
  }catch{empty('词典暂时无法加载，请刷新重试。')}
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
load();
