const BRIDGE_VERSION = '1.0.7';
// FigCN Bridge — 官方 Figma Plugin API 轻量桥接执行器
const FULL_SIZE = { width: 312, height: 404 };
const MINI_SIZE = { width: 164, height: 32 };
figma.showUI(__html__, { width: FULL_SIZE.width, height: FULL_SIZE.height, themeColors: true });

function dockToTopRight() {
  if (typeof figma.ui.reposition !== 'function') return;
  try {
    const b = figma.viewport.bounds;
    if (b) {
      // Figma reposition 使用画布坐标，传右上角边界会自动贴靠画布右上角
      figma.ui.reposition(b.x + b.width, b.y);
    }
  } catch {}
}

const WRITE_TOOLS = new Set([
  'figma_select_nodes',
  'figma_batch_rename',
  'figma_set_image_fill',
  'figma_import_asset',
  'figma_edit_instance',
  'figma_edit_variable',
  'figma_bind_variable',
  'figma_set_variable_mode',
  'figma_create_frame',
  'figma_create_text',
  'figma_update_node',
  'figma_replace_text_color',
  'figma_batch_set_text',
]);

function pushMeta() {
  figma.ui.postMessage({
    type: 'meta-update', bridgeVersion: BRIDGE_VERSION, protocol: 1,
    fileName: figma.root ? figma.root.name : '',
    pageName: figma.currentPage ? figma.currentPage.name : '',
    selectionCount: figma.currentPage ? figma.currentPage.selection.length : 0,
  });
}

figma.on('selectionchange', pushMeta);
figma.on('currentpagechange', pushMeta);
pushMeta();

// ==================== 颜色与精简节点序列化（压缩约 90% 冗余字段） ====================

function toHex(n) {
  return Math.max(0, Math.min(255, Math.round(n * 255)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

function rgbToHex(color, opacity) {
  if (!color) return null;
  const hex = `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
  if (typeof opacity === 'number' && opacity < 0.995) {
    return `${hex} (${Math.round(opacity * 100)}%)`;
  }
  return hex;
}

function parseHexToPaint(hexStr) {
  const s = String(hexStr || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3,8}$/.test(s)) return null;
  let r = 0, g = 0, b = 0, a = 1;
  if (s.length === 3) {
    r = parseInt(s[0] + s[0], 16) / 255;
    g = parseInt(s[1] + s[1], 16) / 255;
    b = parseInt(s[2] + s[2], 16) / 255;
  } else if (s.length === 6 || s.length === 8) {
    r = parseInt(s.slice(0, 2), 16) / 255;
    g = parseInt(s.slice(2, 4), 16) / 255;
    b = parseInt(s.slice(4, 6), 16) / 255;
    if (s.length === 8) a = parseInt(s.slice(6, 8), 16) / 255;
  } else {
    return null;
  }
  return { type: 'SOLID', color: { r, g, b }, opacity: a };
}

function summarizePaints(paints) {
  if (!Array.isArray(paints) || paints.length === 0) return undefined;
  const out = [];
  for (const p of paints) {
    if (!p || p.visible === false) continue;
    if (p.type === 'SOLID') {
      out.push(rgbToHex(p.color, p.opacity));
    } else if (p.type === 'IMAGE') {
      out.push('IMAGE');
    } else {
      out.push(p.type);
    }
  }
  return out.length ? out : undefined;
}

function roundNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : undefined;
}

function serializeNode(node, maxDepth, currentDepth = 0) {
  if (!node) return null;
  const out = {
    id: node.id,
    name: node.name,
    type: node.type,
  };

  if (node.boundVariables && Object.keys(node.boundVariables).length) out.boundVariables = node.boundVariables;
  if (node.explicitVariableModes && Object.keys(node.explicitVariableModes).length) out.explicitVariableModes = node.explicitVariableModes;
  if ('visible' in node && node.visible === false) out.visible = false;
  if ('x' in node) out.x = roundNum(node.x);
  if ('y' in node) out.y = roundNum(node.y);
  if ('width' in node) out.w = roundNum(node.width);
  if ('height' in node) out.h = roundNum(node.height);
  if ('opacity' in node && typeof node.opacity === 'number' && node.opacity < 0.995) {
    out.opacity = roundNum(node.opacity);
  }

  if ('cornerRadius' in node) {
    if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) {
      out.radius = roundNum(node.cornerRadius);
    } else if (node.cornerRadius === figma.mixed && 'topLeftRadius' in node) {
      out.radius = [
        roundNum(node.topLeftRadius),
        roundNum(node.topRightRadius),
        roundNum(node.bottomRightRadius),
        roundNum(node.bottomLeftRadius),
      ];
    }
  }

  if ('fills' in node && node.fills !== figma.mixed) {
    const fills = summarizePaints(node.fills);
    if (fills) out.fills = fills;
  }
  if ('strokes' in node && Array.isArray(node.strokes) && node.strokes.length) {
    const strokes = summarizePaints(node.strokes);
    if (strokes) {
      out.strokes = strokes;
      if ('strokeWeight' in node && typeof node.strokeWeight === 'number') {
        out.strokeWeight = roundNum(node.strokeWeight);
      }
    }
  }

  if ('layoutMode' in node && node.layoutMode && node.layoutMode !== 'NONE') {
    out.layout = {
      mode: node.layoutMode,
      gap: roundNum(node.itemSpacing),
      padding: [
        roundNum(node.paddingTop),
        roundNum(node.paddingRight),
        roundNum(node.paddingBottom),
        roundNum(node.paddingLeft),
      ],
      align: node.counterAxisAlignItems,
      justify: node.primaryAxisAlignItems,
    };
  }

  if (node.type === 'TEXT') {
    const textInfo = { characters: node.characters };
    if (typeof node.fontSize === 'number') textInfo.fontSize = node.fontSize;
    if (node.fontName && node.fontName !== figma.mixed) {
      textInfo.fontFamily = node.fontName.family;
      textInfo.fontStyle = node.fontName.style;
    }
    if (node.textAlignHorizontal) textInfo.align = node.textAlignHorizontal;
    if (node.fills === figma.mixed) {
      textInfo.rangeFills = node.getStyledTextSegments(['fills']).map(({ start, end, fills }) => ({
        start, end, fills: summarizePaints(fills) || [],
      }));
    }
    out.text = textInfo;
  }

  if ('children' in node && Array.isArray(node.children) && node.children.length > 0) {
    if (currentDepth < maxDepth) {
      out.children = node.children.map((c) => serializeNode(c, maxDepth, currentDepth + 1));
    } else {
      out.childCount = node.children.length;
    }
  }

  return out;
}

function uint8ToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    result += chars[(triple >> 18) & 63];
    result += chars[(triple >> 12) & 63];
    result += i + 1 < bytes.length ? chars[(triple >> 6) & 63] : '=';
    result += i + 2 < bytes.length ? chars[triple & 63] : '=';
  }
  return result;
}

async function loadBestFont(preferred) {
  const candidates = [];
  if (preferred && preferred.family && preferred.style) {
    candidates.push(preferred);
  }
  candidates.push(
    { family: 'PingFang SC', style: 'Regular' },
    { family: 'Inter', style: 'Regular' },
    { family: 'Roboto', style: 'Regular' },
    { family: 'Arial', style: 'Regular' }
  );
  for (const font of candidates) {
    try {
      await figma.loadFontAsync(font);
      return font;
    } catch {}
  }
  throw new Error('无法加载可用字体，请确认系统已安装 Inter 或 PingFang SC');
}

async function loadFontsForTextNode(node) {
  if (node.fontName !== figma.mixed) {
    await figma.loadFontAsync(node.fontName);
    return;
  }
  const len = node.characters.length;
  const loaded = new Set();
  for (let i = 0; i < len; i++) {
    const fn = node.getRangeFontName(i, i + 1);
    if (fn && fn !== figma.mixed) {
      const key = `${fn.family}::${fn.style}`;
      if (!loaded.has(key)) {
        await figma.loadFontAsync(fn);
        loaded.add(key);
      }
    }
  }
}

function validateRangeFills(node, args) {
  if (args.rangeFills === undefined) return [];
  if (node.type !== 'TEXT' || args.fill !== undefined || args.text !== undefined) {
    throw new Error('rangeFills 仅适用于文本节点，不能与 fill 或 text 同时使用');
  }
  if (!Array.isArray(args.rangeFills) || !args.rangeFills.length) throw new Error('rangeFills 不能为空');
  const text = node.characters;
  const valid = i => Number.isInteger(i) && i >= 0 && i <= text.length &&
    !(i > 0 && /[\uD800-\uDBFF]/.test(text[i - 1]) && /[\uDC00-\uDFFF]/.test(text[i]));
  const ranges = args.rangeFills.map(({ start, end, fill }) => {
    const paint = typeof fill === 'string' && parseHexToPaint(fill);
    if (!valid(start) || !valid(end) || start >= end || !paint) throw new Error('无效的 UTF-16 区间或 HEX 颜色');
    return { start, end, paint };
  }).sort((a, b) => a.start - b.start);
  if (ranges.some((r, i) => i && r.start < ranges[i - 1].end)) throw new Error('颜色区间不可重叠');
  return ranges;
}

async function loadRangeFonts(node, cache) {
  const text = node.characters;
  if (!text.length) return;
  await Promise.all(node.getRangeAllFontNames(0, text.length).map(font => {
    const key = JSON.stringify([font.family, font.style]);
    if (!cache.has(key)) cache.set(key, figma.loadFontAsync(font));
    return cache.get(key);
  }));
  if (node.characters !== text) throw new Error('字体加载期间文本已变化，请重新读取');
}

async function replaceTextColor(args) {
  const { nodeIds, from, to, digitsOnly = false, dryRun = true } = args;
  if (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.some(id => typeof id !== 'string' || !id.trim()) ||
      ![from, to].every(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) ||
      typeof digitsOnly !== 'boolean' || typeof dryRun !== 'boolean') {
    throw new Error('需要文本节点 ID、#RRGGBB 源色与目标色，以及布尔类型的选项');
  }
  const source = from.toUpperCase();
  if (source === to.toUpperCase()) throw new Error('源色和目标色相同');
  const color = parseHexToPaint(to).color;
  const result = { dryRun, matched: 0, applied: 0, skippedSegments: 0, matches: [], failed: [] };
  const fonts = new Map();
  for (const nodeId of new Set(nodeIds)) {
    try {
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node || node.type !== 'TEXT') throw new Error('未找到文本图层');
      if (!dryRun) await loadRangeFonts(node, fonts);
      for (const segment of node.getStyledTextSegments(['fills', 'fillStyleId'])) {
        const { fills, fillStyleId, characters, start } = segment;
        const paint = fills[0];
        if (fills.length !== 1 || paint.type !== 'SOLID' || paint.visible === false ||
            paint.opacity === 0 || fillStyleId || (paint.boundVariables && paint.boundVariables.color)) {
          result.skippedSegments++;
          continue;
        }
        if (rgbToHex(paint.color) !== source) continue;
        const pattern = digitsOnly ? /[0-9０-９]+/g : /[\s\S]+/g;
        let match;
        while ((match = pattern.exec(characters))) {
          const left = start + match.index;
          const right = left + match[0].length;
          result.matches.push({ nodeId, start: left, end: right, text: match[0] });
          result.matched++;
          if (!dryRun) {
            node.setRangeFills(left, right, [Object.assign({}, paint, { color })]);
            result.applied++;
          }
        }
      }
    } catch (error) {
      result.failed.push({ nodeId, error: String(error) });
    }
  }
  return result;
}

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少或无效的 ' + field);
  return value;
}

async function getTarget(id, type) {
  const node = await figma.getNodeByIdAsync(requiredString(id, 'nodeId'));
  if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE' || (type && type !== node.type)) {
    throw new Error('节点不存在或类型不符: ' + id);
  }
  return node;
}

function paginate(items, args) {
  const { offset = 0, limit = 100 } = args;
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('offset 应为非负整数，limit 应为 1 到 200');
  }
  return { total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null,
    items: items.slice(offset, offset + limit) };
}

function contains(text, query) {
  return !query || text.toLowerCase().includes(query.toLowerCase());
}

function scanNodes(args, audit) {
  if (args.scope && !['selection', 'page'].includes(args.scope)) throw new Error('无效 scope');
  const roots = args.scope === 'page' ? figma.currentPage.children : figma.currentPage.selection;
  if (!roots.length && args.scope !== 'page') throw new Error('请先选择图层，或指定 scope=page');
  // Only roots can have hidden ancestors outside the traversal.
  const stack = roots.filter(root => {
    if (args.includeHidden || args.scope === 'page') return true;
    for (let p = root.parent; p && p.type !== 'PAGE'; p = p.parent) {
      if (p.visible === false) return false;
    }
    return true;
  }).reverse();
  const seen = new Set();
  const matches = [];
  const stats = new Map();
  if (args.color && !/^#[0-9a-f]{6}$/i.test(args.color)) throw new Error('颜色应为 #RRGGBB');
  while (stack.length) {
    const node = stack.pop();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (!args.includeHidden && node.visible === false) continue;
    if ('children' in node) {
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    if (!audit && ((args.nodeType && args.nodeType !== node.type) || !contains(node.name, args.name) ||
        (args.text && (node.type !== 'TEXT' || !contains(node.characters, args.text))))) continue;
    const styles = new Set();
    function addColors(field, paints) {
      if (!Array.isArray(paints)) return;
      for (const p of paints) {
        if (p.type === 'SOLID' && p.visible !== false && p.opacity !== 0) styles.add(field + ':' + rgbToHex(p.color));
      }
    }
    if (audit || args.color) {
      addColors('fill', node.fills);
      if (audit) addColors('stroke', node.strokes);
      if (node.type === 'TEXT' && (audit || node.fills === figma.mixed)) {
        for (const run of node.getStyledTextSegments(['fills', 'fontName', 'fontSize'])) {
          addColors('fill', run.fills);
          if (audit) styles.add('font:' + run.fontName.family + ' ' + run.fontName.style + ' ' + run.fontSize);
        }
      }
    }
    if (audit) {
      for (const style of styles) {
        if (!stats.has(style)) stats.set(style, { style, count: 0, examples: [] });
        const entry = stats.get(style);
        entry.count++;
        if (entry.examples.length < 5) entry.examples.push(node.id);
      }
    } else if (!args.color || styles.has('fill:' + args.color.toUpperCase())) {
      matches.push({ id: node.id, type: node.type, name: node.name, parentId: node.parent && node.parent.id,
        text: node.type === 'TEXT' ? node.characters.slice(0, 120) : undefined });
    }
  }
  return paginate(audit ? Array.from(stats.values()).sort((a,b) => b.count - a.count) : matches, args);
}

async function batchRename(args) {
  const { updates, dryRun = true } = args;
  if (!Array.isArray(updates) || !updates.length || typeof dryRun !== 'boolean' ||
      new Set(updates.map(u => u.nodeId)).size !== updates.length) throw new Error('请提供不重复的改名列表和布尔型 dryRun');
  const result = { dryRun, changes: [], failed: [] };
  for (const item of updates) {
    try {
      const node = await getTarget(item.nodeId);
      if (node.name !== item.expectedName) throw new Error('原名已变化');
      const name = requiredString(item.name, 'name');
      if (!dryRun) node.name = name;
      result.changes.push({ nodeId: node.id, before: item.expectedName, after: name });
    } catch (error) {
      result.failed.push({ nodeId: item.nodeId, error: String(error) });
    }
  }
  return result;
}

function assetInfo(node) {
  return { id: node.id, name: node.name, type: node.type, key: node.key, remote: node.remote };
}

async function getComponents(args) {
  if (args.nodeId) {
    const node = await getTarget(args.nodeId);
    const main = node.type === 'INSTANCE' ? await node.getMainComponentAsync() : node;
    if (!main) return { instance: assetInfo(node), main: null };
    if (!['COMPONENT','COMPONENT_SET'].includes(main.type)) throw new Error('需要组件、组件集或实例');
    const owner = main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : main;
    return { main: assetInfo(main), componentSet: owner.type === 'COMPONENT_SET' ? assetInfo(owner) : undefined,
      definitions: owner.componentPropertyDefinitions, properties: node.type === 'INSTANCE' ? node.componentProperties : undefined,
      variants: owner.type === 'COMPONENT_SET' ? paginate(owner.children.map(assetInfo), args) : undefined };
  }
  if (args.allPages) await figma.loadAllPagesAsync();
  const pages = args.allPages ? figma.root.children : [figma.currentPage];
  const items = [];
  for (const page of pages) {
    for (const node of page.findAllWithCriteria({ types: ['COMPONENT','COMPONENT_SET'] })) {
      if (!node.remote && contains(node.name, args.name)) {
        items.push(Object.assign(assetInfo(node), { pageId: page.id, parentId: node.parent.id }));
      }
    }
  }
  return paginate(items, args);
}

function checkActionFields(args, fields) {
  const allowed = Object.prototype.hasOwnProperty.call(fields, args.action) && fields[args.action];
  if (!allowed || Object.keys(args).some(k => k !== 'action' && !allowed.includes(k))) {
    throw new Error('操作或参数不匹配，请检查 action 和对应字段');
  }
}

async function editInstance(args) {
  checkActionFields(args, {
    create: ['componentId', 'x', 'y'],
    swap: ['componentId', 'instanceId'],
    set: ['instanceId', 'properties'],
  });
  if (args.action === 'set') {
    const instance = await getTarget(args.instanceId, 'INSTANCE');
    const props = args.properties;
    if (!props || typeof props !== 'object' || Array.isArray(props) || !Object.keys(props).length ||
        Object.keys(props).some(k => !Object.prototype.hasOwnProperty.call(instance.componentProperties, k) ||
          !['boolean','string'].includes(typeof props[k]))) throw new Error('请核对实例属性名和类型');
    instance.setProperties(props);
    return { id: instance.id, properties: instance.componentProperties };
  }
  let main = await getTarget(args.componentId);
  if (main.type === 'COMPONENT_SET') main = main.defaultVariant;
  if (main.type !== 'COMPONENT') throw new Error('需要组件 ID');
  if (args.action === 'swap') {
    const instance = await getTarget(args.instanceId, 'INSTANCE');
    instance.swapComponent(main);
    return { id: instance.id, componentId: main.id };
  }
  if (args.action !== 'create') throw new Error('无效实例操作');
  const { x = figma.viewport.center.x, y = figma.viewport.center.y } = args;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('坐标无效');
  const instance = main.createInstance();
  try {
    figma.currentPage.appendChild(instance);
    instance.x = x;
    instance.y = y;
    return { id: instance.id, componentId: main.id };
  } catch (error) {
    instance.remove();
    throw error;
  }
}

function variableInfo(v) {
  return { id: v.id, name: v.name, key: v.key, remote: v.remote, resolvedType: v.resolvedType,
    variableCollectionId: v.variableCollectionId, valuesByMode: v.valuesByMode };
}

function collectionInfo(c) {
  return { id: c.id, key: c.key, name: c.name, defaultModeId: c.defaultModeId, modes: c.modes };
}

async function variableById(id) {
  const v = await figma.variables.getVariableByIdAsync(requiredString(id, 'variableId'));
  if (!v) throw new Error('找不到变量');
  return v;
}

async function collectionById(id) {
  const c = await figma.variables.getVariableCollectionByIdAsync(requiredString(id, 'collectionId'));
  if (!c) throw new Error('找不到变量集合');
  return c;
}

async function editVariable(args) {
  checkActionFields(args, {
    createCollection: ['name'],
    addMode: ['collectionId', 'name'],
    create: ['collectionId', 'name', 'resolvedType', 'modeId', 'value', 'aliasId'],
    set: ['variableId', 'modeId', 'value', 'aliasId'],
  });
  const api = figma.variables;
  if (args.action === 'createCollection') {
    return collectionInfo(api.createVariableCollection(requiredString(args.name, 'name')));
  }
  const existing = args.action === 'set' ? await variableById(args.variableId) : null;
  const collection = await collectionById(existing ? existing.variableCollectionId : args.collectionId);
  if (collection.remote || (existing && existing.remote)) throw new Error('不能修改远程库变量');
  if (args.action === 'addMode') {
    return { modeId: collection.addMode(requiredString(args.name, 'name')), collectionId: collection.id };
  }
  if (!existing && args.action !== 'create') throw new Error('无效变量操作');
  const mode = args.modeId === undefined ? collection.defaultModeId : args.modeId;
  if (!collection.modes.some(m => m.modeId === mode)) throw new Error('模式不属于目标集合');
  const type = existing ? existing.resolvedType : args.resolvedType;
  let value = args.value;
  if (args.aliasId !== undefined) {
    const alias = await variableById(args.aliasId);
    if (value !== undefined || alias.resolvedType !== type || (existing && existing.id === alias.id)) throw new Error('别名类型不符、自引用或同时指定了值');
    value = api.createVariableAlias(alias);
  } else if (type === 'COLOR') {
    if (typeof value !== 'string' || !/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value)) throw new Error('需要 HEX 颜色');
    const paint = parseHexToPaint(value);
    value = Object.assign({}, paint.color, { a: paint.opacity });
  } else if (!((type === 'FLOAT' && Number.isFinite(value)) || (type === 'STRING' && typeof value === 'string') ||
               (type === 'BOOLEAN' && typeof value === 'boolean'))) throw new Error('变量值类型不匹配');
  const target = existing || api.createVariable(requiredString(args.name, 'name'), collection, type);
  try {
    target.setValueForMode(mode, value);
  } catch (error) {
    if (!existing) target.remove();
    throw error;
  }
  return variableInfo(target);
}

async function bindVariable(args) {
  const node = await getTarget(args.nodeId);
  const { field, index = 0, unbind = false } = args;
  if (typeof unbind !== 'boolean' || (unbind && args.variableId !== undefined)) throw new Error('解除绑定时请只传 unbind=true');
  const variable = unbind ? null : await variableById(args.variableId);
  const paintField = field === 'fills' || field === 'strokes';
  if (!paintField && args.index !== undefined) throw new Error('index 仅适用于 fills 或 strokes');
  const type = paintField ? 'COLOR' : field === 'visible' ? 'BOOLEAN' : 'FLOAT';
  if (variable && variable.resolvedType !== type) throw new Error('字段需要 ' + type + ' 变量');
  if (paintField) {
    if (node.type === 'TEXT') await loadRangeFonts(node, new Map());
    const paints = node[field];
    if (!Array.isArray(paints) || !Number.isInteger(index) || index < 0 || !paints[index] ||
        paints[index].type !== 'SOLID' || node[field === 'fills' ? 'fillStyleId' : 'strokeStyleId']) {
      throw new Error('需要无样式的纯色层，跳过混色、样式或无效索引');
    }
    const next = paints.slice();
    next[index] = figma.variables.setBoundVariableForPaint(paints[index], 'color', variable);
    node[field] = next;
  } else {
    if (!['visible','width','height','itemSpacing','paddingLeft','paddingTop','paddingRight','paddingBottom',
      'cornerRadius','opacity','strokeWeight'].includes(field) || !(field in node)) throw new Error('节点不支持此字段');
    node.setBoundVariable(field, variable);
  }
  return { nodeId: node.id, field, variableId: variable ? variable.id : null };
}

function styleColor(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) throw new Error('颜色需要 #RRGGBB 或 #RRGGBBAA');
  const paint = parseHexToPaint(value);
  return Object.assign({}, paint.color, { a: paint.opacity });
}

function planVisuals(node, args) {
  const changes = {};
  if (args.linearGradient !== undefined) {
    const stops = args.linearGradient;
    if (!Array.isArray(stops) || stops.length !== 2 || args.fill !== undefined || args.rangeFills !== undefined ||
        !Array.isArray(node.fills) || node.fills.length > 1 || node.fillStyleId ||
        node.fills.some(p => p.boundVariables && Object.keys(p.boundVariables).length)) {
      throw new Error('渐变需要两种颜色，不能与 fill 或 rangeFills 同用，跳过混色、多层或绑定填充');
    }
    changes.fills = [{ type: 'GRADIENT_LINEAR', gradientTransform: [[1,0,0],[0,1,0]],
      gradientStops: stops.map((color, position) => ({ position, color: styleColor(color) })) }];
  }
  if (args.shadow !== undefined || args.layerBlur !== undefined) {
    if (!Array.isArray(node.effects) || node.effectStyleId) throw new Error('节点不支持效果或已绑定效果样式');
    const effects = node.effects.slice();
    if (args.shadow !== undefined) {
      const { x, y, radius, color } = args.shadow;
      if (![x,y,radius].every(Number.isFinite) || radius < 0) throw new Error('无效阴影参数');
      effects.push({ type:'DROP_SHADOW', offset:{x,y}, radius, color:styleColor(color), visible:true, blendMode:'NORMAL' });
    }
    if (args.layerBlur !== undefined) {
      const radius = args.layerBlur;
      if (!Number.isFinite(radius) || radius < 0 || effects.some(e => e.type === 'LAYER_BLUR')) throw new Error('模糊半径无效或已有图层模糊');
      effects.push({ type:'LAYER_BLUR', blurType:'NORMAL', radius, visible:true });
    }
    changes.effects = effects;
  }
  return changes;
}

// Page by direct children. A collapsed branch can be resumed using its ID.
async function pageStructure(args) {
  const page = figma.currentPage;
  const parent = !args.nodeId || args.nodeId === page.id ? page : await figma.getNodeByIdAsync(args.nodeId);
  let ancestor = parent;
  while (ancestor && ancestor.type !== 'PAGE') ancestor = ancestor.parent;
  if (!parent || !ancestor || ancestor.id !== page.id || !('children' in parent)) throw new Error('请指定当前页面内的容器节点');
  const depth = args.depth === undefined ? 2 : args.depth;
  if (!Number.isInteger(depth) || depth < 0 || depth > 4) throw new Error('depth 应为 0 到 4');
  const offset = args.offset === undefined ? 0 : args.offset;
  const slice = paginate(parent.children, Object.assign({ limit: 50 }, args));
  let budget = 24000;
  function outline(n, level) {
    const children = 'children' in n ? n.children : [];
    const item = { id: n.id, type: n.type, name: n.name.slice(0, 200), childCount: children.length };
    for (const [key, field] of [['x','x'],['y','y'],['width','w'],['height','h']]) {
      if (typeof n[key] === 'number') item[field] = roundNum(n[key]);
    }
    if (n.visible === false) item.visible = false;
    const cost = JSON.stringify(item).length + 16;
    if (cost > budget) return null;
    budget -= cost;
    if (level && children.length) {
      item.children = [];
      for (const child of children) {
        const entry = outline(child, level - 1);
        if (!entry) { item.nextOffset = item.children.length; break; }
        item.children.push(entry);
      }
    }
    return item;
  }
  const children = [];
  for (const node of slice.items) {
    const item = outline(node, depth);
    if (!item) break;
    children.push(item);
  }
  const end = offset + children.length;
  return { fileName: figma.root.name, pageId: page.id, pageName: page.name, nodeId: parent.id,
    total: slice.total, offset, nextOffset: end < slice.total ? end : null, children };
}

const DELETE_TOOLS = new Set(['figma_delete_nodes', 'figma_delete_variable', 'figma_delete_variable_collection']);

async function deleteTargets(tool, args) {
  if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') throw new Error('dryRun 必须为布尔值');
  const dryRun = args.dryRun !== false;
  const targets = [];
  let impact;
  if (tool === 'figma_delete_nodes') {
    if (!Array.isArray(args.nodeIds) || !args.nodeIds.length || args.nodeIds.length > 100) {
      throw new Error('需要 1 到 100 个明确的图层 ID');
    }
    const ids = new Set(args.nodeIds);
    const pageId = figma.currentPage.id;
    const nodes = await Promise.all(Array.from(ids, id => getTarget(id)));
    for (const node of nodes) {
      if (node.removed || node.locked) throw new Error('目标已删除或锁定');
      let parent = node.parent;
      let covered = false;
      while (parent && parent.type !== 'PAGE') {
        if (ids.has(parent.id)) covered = true;
        if (parent.locked) throw new Error('父级已锁定');
        parent = parent.parent;
      }
      if (!parent || parent.id !== pageId || figma.currentPage.id !== pageId) throw new Error('只能删除当前页图层');
      if (!covered) targets.push(node);
    }
    let count = 0;
    const stack = targets.slice();
    while (stack.length) {
      const node = stack.pop();
      count++;
      if ('children' in node) for (const child of node.children) stack.push(child);
    }
    impact = { nodeCountIncludingDescendants: count };
  } else {
    const collection = tool === 'figma_delete_variable_collection';
    const item = collection ? await collectionById(args.collectionId) : await variableById(args.variableId);
    if (item.remote) throw new Error('不能删除远程库资源');
    targets.push(item);
    impact = { variableCount: collection ? item.variableIds.length : 1,
      warning: '删除可能影响绑定和别名，未扫描跨文件引用' };
  }
  const items = targets.map(item => ({id:item.id, name:item.name}));
  if (args.expectedName !== undefined && (items.length !== 1 || items[0].name !== args.expectedName)) {
    throw new Error('目标名称不匹配，已取消删除');
  }
  const result = { dryRun, items, impact, deleted: [], failed: [] };
  if (dryRun) return result;
  // No await between preflight and the final undo boundary.
  figma.commitUndo();
  for (let i = 0; i < targets.length; i++) {
    try {
      targets[i].remove();
      result.deleted.push(items[i].id);
    } catch (error) {
      result.failed.push({id: items[i].id, error: String(error)});
      result.skipped = items.slice(i + 1).map(item => item.id);
      break;
    }
  }
  if (result.deleted.length) {
    try { figma.commitUndo(); }
    catch (error) { result.undoWarning = String(error); }
  }
  return result;
}

async function executeTool(tool, args, readOnly) {
  const preview = (tool === 'figma_replace_text_color' || tool === 'figma_batch_rename') && args.dryRun !== false;
  if (readOnly && ((WRITE_TOOLS.has(tool) && !preview) || (DELETE_TOOLS.has(tool) && args.dryRun === false))) {
    throw new Error('当前已开启「只读保护模式」，已拦截写入操作。如需允许 AI 修改画布，请在 FigCN Bridge 面板关闭只读保护。');
  }

  switch (tool) {
    case 'figma_delete_nodes':
    case 'figma_delete_variable':
    case 'figma_delete_variable_collection':
      return deleteTargets(tool, args);
    case 'figma_get_status': {
      return {
        connected: true, bridgeVersion: BRIDGE_VERSION, protocol: 1,
        capabilities: ['rangeFills', 'textColorPreview', 'designAudit', 'components', 'variables', 'pagePagination', 'imageFill'],
        fileName: figma.root.name,
        pageName: figma.currentPage.name,
        pageId: figma.currentPage.id,
        selectionCount: figma.currentPage.selection.length,
        selectionIds: figma.currentPage.selection.map((n) => n.id),
        readOnly: !!readOnly,
      };
    }

    case 'figma_get_selection': {
      const depth = Math.max(1, Math.min(8, Number(args.depth || 4)));
      const sel = figma.currentPage.selection;
      return {
        pageName: figma.currentPage.name,
        count: sel.length,
        nodes: sel.map((n) => serializeNode(n, depth, 0)),
      };
    }

    case 'figma_get_node': {
      const nodeId = String(args.nodeId || '').trim();
      if (!nodeId) throw new Error('缺少必需参数 nodeId');
      const depth = Math.max(1, Math.min(8, Number(args.depth || 4)));
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node) throw new Error(`未找到节点: ${nodeId}`);
      return serializeNode(node, depth, 0);
    }

    case 'figma_get_page_structure':
      return pageStructure(args);

    case 'figma_find_nodes':
    case 'figma_audit_styles':
      return scanNodes(args, tool === 'figma_audit_styles');
    case 'figma_get_text_runs': {
      const node = await getTarget(args.nodeId, 'TEXT');
      return paginate(node.getStyledTextSegments(['fills', 'fontName', 'fontSize', 'lineHeight',
        'letterSpacing', 'textStyleId', 'fillStyleId', 'textDecoration', 'textCase']), args);
    }
    case 'figma_select_nodes': {
      if (!Array.isArray(args.nodeIds) || !args.nodeIds.length) throw new Error('需要 nodeIds');
      const nodes = await Promise.all(Array.from(new Set(args.nodeIds)).map(id => getTarget(id)));
      for (const node of nodes) {
        let page = node.parent;
        while (page && page.type !== 'PAGE') page = page.parent;
        if (!page || page.id !== figma.currentPage.id) throw new Error('只能定位当前页图层');
      }
      figma.currentPage.selection = nodes;
      if (args.zoom !== false) figma.viewport.scrollAndZoomIntoView(nodes);
      return { selected: figma.currentPage.selection.map(n => n.id) };
    }
    case 'figma_batch_rename':
      return batchRename(args);
    case 'figma_get_components':
      return getComponents(args);
    case 'figma_set_image_fill': {
      const node = await getTarget(args.nodeId);
      if (!('fills' in node)) throw new Error('该节点不支持填充');
      const mode = args.scaleMode === undefined ? 'FIT' : args.scaleMode;
      if (mode !== 'FIT' && mode !== 'FILL') throw new Error('scaleMode 仅支持 FIT 或 FILL');
      const data = requiredString(args.imageBase64, 'imageBase64').replace(/^data:image\/png;base64,/i, '');
      const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
      if (data.length * 3 / 4 - padding > 4 * 1024 * 1024) throw new Error('PNG 超过 4 MiB');
      if (!data || data.length % 4 || /[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding))) {
        throw new Error('无效的 PNG Base64');
      }
      const bytes = figma.base64Decode(data);
      if (![137,80,78,71,13,10,26,10].every((value, i) => bytes[i] === value)) {
        throw new Error('需要 PNG 图片');
      }
      const image = figma.createImage(bytes);
      node.fills = [{ type: 'IMAGE', imageHash: image.hash, scaleMode: mode }];
      return { nodeId: node.id, imageHash: image.hash, scaleMode: mode };
    }
    case 'figma_import_asset': {
      const key = requiredString(args.key, 'key');
      try {
        if (args.kind === 'VARIABLE') return variableInfo(await figma.variables.importVariableByKeyAsync(key));
        if (args.kind === 'COMPONENT') return assetInfo(await figma.importComponentByKeyAsync(key));
        if (args.kind === 'COMPONENT_SET') return assetInfo(await figma.importComponentSetByKeyAsync(key));
      } catch (error) {
        const hint = args.kind === 'VARIABLE' ? '请使用已发布变量自身的 key，不能使用集合 key 或变量 ID' : '请使用对应类型的已发布资源 key';
        throw new Error(hint + '，并确认有团队库访问权限。' + String(error));
      }
      throw new Error('无效的导入类型');
    }
    case 'figma_edit_instance':
      return editInstance(args);
    case 'figma_get_library_variables': {
      const library = figma.teamLibrary;
      const entries = args.collectionKey === undefined ? await library.getAvailableLibraryVariableCollectionsAsync()
        : await library.getVariablesInLibraryCollectionAsync(requiredString(args.collectionKey, 'collectionKey'));
      return paginate(entries.filter(item => contains(item.name, args.name)), args);
    }
    case 'figma_edit_variable':
      return editVariable(args);
    case 'figma_bind_variable':
      return bindVariable(args);
    case 'figma_set_variable_mode': {
      const node = await getTarget(args.nodeId);
      const collection = await collectionById(args.collectionId);
      if (args.inherit === true && args.modeId === undefined) node.clearExplicitVariableModeForCollection(collection);
      else if (!args.inherit && collection.modes.some(m => m.modeId === args.modeId)) {
        node.setExplicitVariableModeForCollection(collection, args.modeId);
      } else throw new Error('请指定集合内的 modeId 或 inherit=true');
      return { nodeId: node.id, explicitVariableModes: node.explicitVariableModes };
    }

    case 'figma_get_variables': {
      const collections = figma.variables && figma.variables.getLocalVariableCollectionsAsync
        ? await figma.variables.getLocalVariableCollectionsAsync()
        : [];
      const variables = figma.variables && figma.variables.getLocalVariablesAsync
        ? await figma.variables.getLocalVariablesAsync()
        : [];
      const paintStyles = figma.getLocalPaintStylesAsync
        ? await figma.getLocalPaintStylesAsync()
        : [];
      const textStyles = figma.getLocalTextStylesAsync
        ? await figma.getLocalTextStylesAsync()
        : [];

      const page = paginate(variables.filter(v => contains(v.name, args.name)), Object.assign({ limit: 200 }, args));
      return {
        collections: collections.map(collectionInfo),
        variables: page.items.map(variableInfo),
        total: page.total,
        nextOffset: page.nextOffset,
        paintStyles: paintStyles.slice(0, 100).map((s) => ({
          id: s.id,
          name: s.name,
          paints: summarizePaints(s.paints),
        })),
        textStyles: textStyles.slice(0, 100).map((s) => ({
          id: s.id,
          name: s.name,
          fontSize: s.fontSize,
          fontFamily: s.fontName ? s.fontName.family : undefined,
          fontStyle: s.fontName ? s.fontName.style : undefined,
        })),
      };
    }

    case 'figma_export_image': {
      let node = null;
      if (args.nodeId) {
        node = await figma.getNodeByIdAsync(String(args.nodeId));
      } else {
        node = figma.currentPage.selection[0] || null;
      }
      if (!node || typeof node.exportAsync !== 'function') {
        throw new Error('请先在 Figma 中选中一个图层，或传入有效的 nodeId');
      }
      const format = String(args.format || 'PNG').toUpperCase();
      if (!['PNG','SVG'].includes(format)) throw new Error('格式应为 PNG 或 SVG');
      const scale = args.scale === undefined ? 1 : args.scale;
      if (format === 'PNG' && (!Number.isFinite(scale) || scale < 0.5 || scale > 2)) throw new Error('PNG 倍率应为 0.5 到 2');
      const bytes = await node.exportAsync(format === 'SVG' ? { format } :
        { format, constraint: { type: 'SCALE', value: scale } });
      const file = args.output === 'file';
      if (bytes.length > 16 * 1024 * 1024) throw new Error('导出超过 16 MiB，请缩小节点范围或降低 PNG 倍率');
      if (!file && bytes.length > (format === 'SVG' ? 48000 : 512000)) {
        throw new Error('导出内容过大，请使用支持 output=file 的新版 FigCN 内核保存到本地，或缩小节点范围');
      }
      const result = { nodeId: node.id, name: node.name, width: roundNum(node.width),
        height: roundNum(node.height), format, mimeType: format === 'SVG' ? 'image/svg+xml' : 'image/png' };
      if (format === 'SVG' && !file) {
        result.svg = decodeURIComponent(Array.from(bytes, b => '%' + ('0' + b.toString(16)).slice(-2)).join(''));
      } else {
        result.base64 = figma.base64Encode ? figma.base64Encode(bytes) : uint8ToBase64(bytes);
      }
      return result;
    }

    case 'figma_create_frame': {
      const frame = figma.createFrame();
      frame.name = String(args.name || 'AI Frame');
      const w = Math.max(1, Number(args.width || 375));
      const h = Math.max(1, Number(args.height || 200));
      frame.resize(w, h);

      if (args.fill) {
        const paint = parseHexToPaint(args.fill);
        if (paint) frame.fills = [paint];
      }
      if (typeof args.cornerRadius === 'number') {
        frame.cornerRadius = Math.max(0, args.cornerRadius);
      }
      if (args.layoutMode && ['HORIZONTAL', 'VERTICAL'].includes(args.layoutMode)) {
        frame.layoutMode = args.layoutMode;
        if (typeof args.itemSpacing === 'number') frame.itemSpacing = args.itemSpacing;
        if (typeof args.padding === 'number') {
          frame.paddingTop = args.padding;
          frame.paddingRight = args.padding;
          frame.paddingBottom = args.padding;
          frame.paddingLeft = args.padding;
        }
      }

      let parent = figma.currentPage;
      if (args.parentId) {
        const p = await figma.getNodeByIdAsync(String(args.parentId));
        if (p && 'appendChild' in p) parent = p;
      }
      parent.appendChild(frame);

      if (typeof args.x === 'number') frame.x = args.x;
      else if (parent === figma.currentPage) frame.x = Math.round(figma.viewport.center.x - w / 2);
      if (typeof args.y === 'number') frame.y = args.y;
      else if (parent === figma.currentPage) frame.y = Math.round(figma.viewport.center.y - h / 2);

      figma.currentPage.selection = [frame];
      figma.viewport.scrollAndZoomIntoView([frame]);
      pushMeta();
      return serializeNode(frame, 1, 0);
    }

    case 'figma_create_text': {
      const textStr = String(args.text || '');
      const font = await loadBestFont();
      const textNode = figma.createText();
      textNode.fontName = font;
      textNode.characters = textStr;
      if (args.name) textNode.name = String(args.name);
      if (typeof args.fontSize === 'number' && args.fontSize > 0) {
        textNode.fontSize = args.fontSize;
      }
      if (args.color) {
        const paint = parseHexToPaint(args.color);
        if (paint) textNode.fills = [paint];
      }

      let parent = figma.currentPage;
      if (args.parentId) {
        const p = await figma.getNodeByIdAsync(String(args.parentId));
        if (p && 'appendChild' in p) parent = p;
      }
      parent.appendChild(textNode);

      if (typeof args.x === 'number') textNode.x = args.x;
      else if (parent === figma.currentPage) textNode.x = Math.round(figma.viewport.center.x);
      if (typeof args.y === 'number') textNode.y = args.y;
      else if (parent === figma.currentPage) textNode.y = Math.round(figma.viewport.center.y);

      pushMeta();
      return serializeNode(textNode, 1, 0);
    }

    case 'figma_replace_text_color':
      return replaceTextColor(args);

    case 'figma_update_node': {
      const nodeId = String(args.nodeId || '').trim();
      if (!nodeId) throw new Error('缺少必需参数 nodeId');
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node) throw new Error(`未找到节点: ${nodeId}`);

      const ranges = validateRangeFills(node, args);
      const changes = planVisuals(node, args);
      if (args.strokes !== undefined || args.stroke !== undefined) throw new Error('请使用 strokeColor 和 strokeOpacity');
      if (args.strokeColor !== undefined || args.strokeOpacity !== undefined) {
        const paints = node.strokes;
        if (!Array.isArray(paints) || paints.length !== 1 || paints[0].type !== 'SOLID' ||
            node.strokeStyleId || (paints[0].boundVariables && paints[0].boundVariables.color)) {
          throw new Error('仅支持已有的单层纯色描边，跳过绑定或样式');
        }
        const next = Object.assign({}, paints[0]);
        if (args.strokeColor !== undefined) {
          if (typeof args.strokeColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(args.strokeColor)) throw new Error('描边颜色需要 #RRGGBB');
          next.color = parseHexToPaint(args.strokeColor).color;
        }
        if (args.strokeOpacity !== undefined) {
          if (!Number.isFinite(args.strokeOpacity) || args.strokeOpacity < 0 || args.strokeOpacity > 1) throw new Error('无效描边不透明度');
          next.opacity = args.strokeOpacity;
        }
        changes.strokes = [next];
      }
      if (ranges.length || (node.type === 'TEXT' && (changes.fills || changes.strokes))) await loadRangeFonts(node, new Map());
      for (const { start, end, paint } of ranges) node.setRangeFills(start, end, [paint]);
      for (const field of Object.keys(changes)) node[field] = changes[field];
      if (typeof args.name === 'string') node.name = args.name;
      if (typeof args.visible === 'boolean' && 'visible' in node) node.visible = args.visible;
      if (typeof args.opacity === 'number' && 'opacity' in node) {
        node.opacity = Math.max(0, Math.min(1, args.opacity));
      }
      if (typeof args.x === 'number' && 'x' in node) node.x = args.x;
      if (typeof args.y === 'number' && 'y' in node) node.y = args.y;
      if ((typeof args.width === 'number' || typeof args.height === 'number') && 'resize' in node) {
        const nextW = typeof args.width === 'number' ? Math.max(1, args.width) : node.width;
        const nextH = typeof args.height === 'number' ? Math.max(1, args.height) : node.height;
        node.resize(nextW, nextH);
      }
      if (args.fill && 'fills' in node) {
        const paint = parseHexToPaint(args.fill);
        if (paint) node.fills = [paint];
      }
      if (typeof args.cornerRadius === 'number' && 'cornerRadius' in node) {
        node.cornerRadius = Math.max(0, args.cornerRadius);
      }
      if (typeof args.text === 'string' && node.type === 'TEXT') {
        await loadFontsForTextNode(node);
        node.characters = args.text;
      }

      return serializeNode(node, 1, 0);
    }

    case 'figma_batch_set_text': {
      const updates = Array.isArray(args.updates) ? args.updates : [];
      if (!updates.length) throw new Error('updates 列表不能为空');
      const succeeded = [];
      const failed = [];
      for (const item of updates) {
        const nodeId = String(item && item.nodeId ? item.nodeId : '').trim();
        const newText = item && typeof item.text === 'string' ? item.text : '';
        try {
          const node = await figma.getNodeByIdAsync(nodeId);
          if (!node || node.type !== 'TEXT') {
            failed.push({ nodeId, error: '节点不存在或不是文本图层' });
            continue;
          }
          await loadFontsForTextNode(node);
          node.characters = newText;
          succeeded.push({ nodeId, name: node.name });
        } catch (err) {
          failed.push({ nodeId, error: String(err && err.message ? err.message : err) });
        }
      }
      return { total: updates.length, succeededCount: succeeded.length, failedCount: failed.length, succeeded, failed };
    }

    default:
      throw new Error(`未知工具: ${tool}`);
  }
}

figma.ui.onmessage = async (msg) => {
  if (!msg) return;
  if (msg.type === 'request-meta') return pushMeta();
  if (msg.type === 'ui-resize') {
    if (msg.mini) {
      figma.ui.resize(MINI_SIZE.width, MINI_SIZE.height);
      dockToTopRight();
    } else {
      figma.ui.resize(FULL_SIZE.width, FULL_SIZE.height);
      dockToTopRight();
    }
    return;
  }
  if (msg.type !== 'mcp-command') return;
  try {
    if (msg.packVersion !== BRIDGE_VERSION || msg.protocol !== 1) throw new Error('版本不兼容，请同步更新 FigCN 与 Bridge');
    if (DELETE_TOOLS.has(msg.tool) && msg.args && msg.args.dryRun === false && msg.deleteSupported !== true) {
      throw new Error('执行删除需要 FigCN 4.2.3 或更高版本，请升级客户端');
    }
    const data = await executeTool(msg.tool, msg.args || {}, !!msg.readOnly);
    figma.ui.postMessage({
      type: 'mcp-result',
      callId: msg.callId,
      tool: msg.tool,
      startedAt: msg.startedAt,
      ok: true,
      data,
    });
  } catch (err) {
    figma.ui.postMessage({
      type: 'mcp-result',
      callId: msg.callId,
      tool: msg.tool,
      startedAt: msg.startedAt,
      ok: false,
      error: String(err && err.message ? err.message : err),
    });
  }
};
