const groups = document.querySelectorAll('#filters button');
const tools = [...document.querySelectorAll('#catalog details')];
const search = document.querySelector('input[type="search"]');
function filter(group) {
  for (const button of groups) button.setAttribute('aria-pressed', String(button === group));
  const query = search.value.trim().toLowerCase();
  let hits = 0;
  for (const item of tools) {
    const inGroup = group === groups[0] || item.dataset.group === group.textContent;
    item.hidden = !inGroup || !(item.dataset.group + item.textContent).toLowerCase().includes(query);
    if (!item.hidden) hits++;
  }
  document.querySelector('#count').textContent = hits + ' 个工具';
  document.querySelector('#empty').hidden = hits !== 0;
}
for (const group of groups) group.onclick = () => filter(group);
search.oninput = () => filter(document.querySelector('#filters [aria-pressed=true]'));
document.querySelector('#empty button').onclick = () => {
  search.value = '';
  filter(groups[0]);
  search.focus();
};
const states = document.querySelectorAll('[data-color]');
for (const button of states) button.onclick = () => {
  document.querySelector('.price').style.setProperty('--price', button.dataset.color);
  for (const other of states) other.setAttribute('aria-pressed', String(other === button));
};
for (const button of document.querySelectorAll('.copy')) {
  const label = button.textContent;
  button.setAttribute('aria-live','polite');
  let timer;
  button.onclick = async () => {
    const source = button.previousElementSibling;
    try {
      await navigator.clipboard.writeText(source.textContent);
      button.textContent = '已复制';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = '请手动复制';
    }
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = label; }, 2000);
  };
}
