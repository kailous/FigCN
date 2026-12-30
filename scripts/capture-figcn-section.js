// Run in an authorized browser page. Returns arguments for figma_html_to_figma.
// No navigation, clipboard access, network requests or page mutations.
function captureFigcnSection(element) {
  if (!(element instanceof HTMLElement)) throw Error('请选择一个可见的 HTML 容器');
  const bounds = element.getBoundingClientRect();
  if (!bounds.width || !bounds.height || bounds.width > 10000) throw Error('选区不可见或过宽');
  const wrapper = document.createElement('div');
  wrapper.style.cssText = 'position:relative;width:' + bounds.width + 'px;height:' + bounds.height + 'px';
  let count = 1;
  function box(rect, origin, style) {
    if (++count > 390) throw Error('节点过多，请缩小网页选区');
    const node = document.createElement('div');
    node.style.cssText = 'position:absolute;box-sizing:border-box;margin:0;padding:0';
    node.style.left = rect.left - origin.left + 'px';
    node.style.top = rect.top - origin.top + 'px';
    node.style.width = rect.width + 'px';
    node.style.height = rect.height + 'px';
    for (const k of ['fontSize','lineHeight','letterSpacing','fontWeight','color','textAlign','whiteSpace']) {
      node.style[k] = style[k];
    }
    return node;
  }
  function visit(source, parent, origin, depth) {
    if (depth > 20) throw Error('层级过深，请缩小网页选区');
    if (!(source instanceof HTMLElement) ||
        source.matches('script,style,template,iframe,object,embed,video,audio,canvas,img,input,textarea,select,[hidden],[aria-hidden="true"]') ||
        source.isContentEditable) return;
    const style = getComputedStyle(source);
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return;
    const rect = source.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const node = box(rect,origin,style);
    node.style.backgroundColor = style.backgroundColor;
    node.style.borderRadius = style.borderTopLeftRadius;
    node.style.opacity = style.opacity;
    node.id = source.localName;
    parent.appendChild(node);
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(child);
        const line = range.getBoundingClientRect();
        if (!line.width || !line.height) continue;
        const label = box(line,rect,style);
        label.textContent = child.textContent;
        node.appendChild(label);
        count++;
      } else if (child.nodeType === Node.ELEMENT_NODE) visit(child,node,rect,depth+1);
    }
  }
  visit(element,wrapper,bounds,0);
  if (!wrapper.children.length) throw Error('需要可见的非表单容器');
  const html = wrapper.outerHTML;
  if (html.length > 500000 || count > 398) throw Error('选区过大，请拆分');
  return {html, width:Math.ceil(bounds.width)};
}
