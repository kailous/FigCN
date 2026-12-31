const BRIDGE_VERSION = '1.1.1';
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
  'figma_edit_motion',
  'figma_apply_shader',
  'figma_set_video_fill',
  'figma_html_to_figma',
  'figma_code_mapping',
  'figma_import_images',
  'figma_replace_images',
  'figma_import_svg',
  'figma_create_shape',
  'figma_create_vector',
  'figma_set_auto_layout',
  'figma_align_nodes',
  'figma_clone_nodes',
  'figma_move_nodes',
  'figma_group_nodes',
  'figma_ungroup_nodes',
  'figma_create_variants',
  'figma_boolean_operation',
  'figma_set_mask',
  'figma_create_component',
  'figma_edit_component_properties',
  'figma_detach_instance',
  'figma_manage_pages',
  'figma_set_reactions',
  'figma_edit_style',
  'figma_save_version',
  'figma_generate_diagram',
  'figma_batch_operations',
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
    renameMode: ['collectionId','modeId','name'],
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
  if (args.action === 'renameMode') {
    check(collection.modes.some(m => m.modeId === args.modeId), '无效模式');
    collection.renameMode(args.modeId, requiredString(args.name,'name'));
    return collectionInfo(collection);
  }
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

// Keep the writable surface explicit. Never dispatch a caller-supplied method or property.
function check(ok, message) {
  if (!ok) throw new Error(message);
}
function list(value, max = 100) {
  check(Array.isArray(value) && value.length && value.length <= max, '需要 1 到 ' + max + ' 项');
  return value;
}
function pickFields(input, keys) {
  const out = {};
  for (const key of keys.split(' ')) {
    const value = input[key];
    if (value !== undefined && value !== figma.mixed) out[key] = value;
  }
  return out;
}
async function containerFor(id) {
  const parent = !id || id === figma.currentPage.id ? figma.currentPage : await figma.getNodeByIdAsync(id);
  check(parent && typeof parent.appendChild === 'function' && !['DOCUMENT','INSTANCE'].includes(parent.type), '无效或不可编辑的父级');
  return parent;
}
async function targets(ids, sameParent = false) {
  check(new Set(list(ids)).size === ids.length, '图层 ID 重复');
  const nodes = await Promise.all(ids.map(id => getTarget(id)));
  if (sameParent) check(nodes.every(n => n.parent === nodes[0].parent), '只能操作同一父级的图层');
  for (const node of nodes) {
    for (let p = node.parent; p; p = p.parent) check(!nodes.includes(p), '不能同时操作祖先和后代');
  }
  return nodes;
}
const layoutKeys = 'layoutMode layoutWrap primaryAxisSizingMode counterAxisSizingMode primaryAxisAlignItems counterAxisAlignItems counterAxisAlignContent itemSpacing counterAxisSpacing paddingTop paddingRight paddingBottom paddingLeft clipsContent layoutPositioning layoutSizingHorizontal layoutSizingVertical layoutGrow layoutAlign minWidth minHeight maxWidth maxHeight';
const visualKeys = 'rotation locked isMask maskType constraints topLeftRadius topRightRadius bottomRightRadius bottomLeftRadius strokeWeight strokeAlign blendMode dashPattern fills effects';
const typeKeys = 'fontSize lineHeight letterSpacing paragraphSpacing textAlignHorizontal textAlignVertical textAutoResize textTruncation maxLines textDecoration textCase';
const rangeKeys = 'fontSize lineHeight letterSpacing textDecoration textCase';

function layoutPatch(args) {
  const patch = pickFields(args, layoutKeys);
  if (args.padding !== undefined) {
    for (const k of ['paddingTop','paddingRight','paddingBottom','paddingLeft']) {
      if (patch[k] === undefined) patch[k] = args.padding;
    }
  }
  return patch;
}
function typedFields(args, keys) {
  const patch = pickFields(args, keys);
  for (const key of ['lineHeight','letterSpacing']) {
    if (Number.isFinite(patch[key])) patch[key] = { value: patch[key], unit: 'PIXELS' };
  }
  return patch;
}
async function prepareTypography(node, args, characters) {
  const patch = typedFields(args, typeKeys);
  const ranges = args.textStyles === undefined ? [] : list(args.textStyles);
  if (!Object.keys(patch).length && !ranges.length && !args.fontName) return () => {};
  check(node.type === 'TEXT', '排版属性仅适用于文字节点');
  await loadFontsForTextNode(node);
  if (args.fontName) {
    await figma.loadFontAsync(args.fontName);
  }
  const plans = [];
  for (const range of ranges) {
    const { start, end } = range;
    check(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= characters.length, '富文本区间越界');
    check(!/[\uDC00-\uDFFF]/.test(characters[start]) && !/[\uDC00-\uDFFF]/.test(characters[end]), '不能拆分代理对');
    const fields = typedFields(range, rangeKeys);
    if (range.fontName) {
      await figma.loadFontAsync(range.fontName);
      fields.fontName = range.fontName;
    }
    if (range.color) {
      const paint = parseHexToPaint(range.color);
      check(paint, '无效的文字颜色');
      fields.fills = [paint];
    }
    check(Object.keys(fields).length, '富文本属性为空');
    plans.push({ start, end, fields });
  }
  return () => {
    if (args.fontName) node.fontName = args.fontName;
    Object.assign(node, patch);
    for (const { start, end, fields } of plans) {
      for (const k of Object.keys(fields)) {
        node['setRange' + k[0].toUpperCase() + k.slice(1)](start, end, fields[k]);
      }
    }
  };
}
function planProperties(node, args) {
  const patch = Object.assign(layoutPatch(args), pickFields(args, visualKeys));
  if (args.strokePaints !== undefined) patch.strokes = args.strokePaints;
  if (patch.fills !== undefined) check(!args.fill && !args.linearGradient && !args.rangeFills, '填充参数冲突');
  if (patch.effects !== undefined) check(!args.shadow && args.layerBlur === undefined, '效果参数冲突');
  if (patch.strokes !== undefined) check(!args.strokeColor && args.strokeOpacity === undefined, '描边参数冲突');
  for (const k of Object.keys(patch)) {
    check(k in node, '当前图层不支持 ' + k);
    if (['fills','effects','strokes'].includes(k)) check(Array.isArray(patch[k]), '需要数组 ' + k);
  }
  return () => {
    Object.assign(node, patch);
    if (args.flipHorizontal || args.flipVertical) {
      const [[a,b,x],[c,d,y]] = node.relativeTransform;
      const h = args.flipHorizontal ? -1 : 1, v = args.flipVertical ? -1 : 1;
      const dx = h < 0 ? node.width : 0, dy = v < 0 ? node.height : 0;
      node.relativeTransform = [[a*h,b*v,x+a*dx+b*dy],[c*h,d*v,y+c*dx+d*dy]];
    }
  };
}
async function createGraphic(args, factory) {
  const parent = await containerFor(args.parentId);
  const node = factory();
  try {
    parent.appendChild(node);
    if (args.name) node.name = args.name;
    if (args.width !== undefined || args.height !== undefined) {
      const w = args.width === undefined ? node.width : args.width;
      const h = args.height === undefined ? node.height : args.height;
      check(w > 0 && (h > 0 || (h === 0 && node.type === 'LINE')), '无效尺寸');
      node.resize(w, h);
    }
    if (args.fill) {
      const paint = parseHexToPaint(args.fill);
      check(paint, '无效填充');
      node.fills = [paint];
    }
    if (args.cornerRadius !== undefined) node.cornerRadius = args.cornerRadius;
    planProperties(node, args)();
    if (args.x !== undefined) node.x = args.x;
    if (args.y !== undefined) node.y = args.y;
    return serializeNode(node, 0);
  } catch (error) {
    node.remove();
    throw error;
  }
}

function imageFormat(bytes) {
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return 'PNG';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'JPG';
  if (String.fromCharCode(...bytes.slice(0,6)).match(/^GIF8[79]a$/)) return 'GIF';
  throw new Error('需要 PNG、JPEG 或 GIF 图片');
}
function imagePaint(args) {
  const data = requiredString(args.imageBase64, 'imageBase64').trim().replace(/^data:image\/(png|jpe?g|gif);base64,/i, '');
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  check(data.length * 3 / 4 - padding <= 16 * 1024 * 1024, 'PNG / JPEG / GIF 超过 16 MiB');
  check(data && !(data.length % 4) && !/[^A-Za-z0-9+/]/.test(data.slice(0, data.length - padding)), '无效的 PNG / JPEG / GIF Base64');
  const bytes = figma.base64Decode(data);
  imageFormat(bytes);
  const scaleMode = args.scaleMode === undefined ? 'FIT' : args.scaleMode;
  check(['FIT','FILL','CROP','TILE'].includes(scaleMode), '无效 scaleMode');
  const paint = { type: 'IMAGE', scaleMode };
  if (scaleMode === 'CROP') {
    const matrix = args.imageTransform;
    check(Array.isArray(matrix) && matrix.length === 2 && matrix.every(r => Array.isArray(r) && r.length === 3 && r.every(Number.isFinite)), 'CROP 需要 2×3 imageTransform');
    paint.imageTransform = matrix;
  }
  if (scaleMode === 'TILE') {
    paint.scalingFactor = args.scalingFactor === undefined ? 1 : args.scalingFactor;
    check(Number.isFinite(paint.scalingFactor) && paint.scalingFactor > 0, '无效平铺比例');
  }
  if (args.opacity !== undefined) {
    check(Number.isFinite(args.opacity) && args.opacity >= 0 && args.opacity <= 1, '无效不透明度');
    paint.opacity = args.opacity;
  }
  paint.imageHash = figma.createImage(bytes).hash;
  return paint;
}
async function setImage(args) {
  const node = await getTarget(args.nodeId);
  check('fills' in node, '该节点不支持填充');
  const fills = [];
  if (args.index !== undefined) {
    check(Array.isArray(node.fills) && Number.isInteger(args.index) && args.index >= 0 && args.index <= node.fills.length, '无效填充索引');
    fills.push(...node.fills);
  }
  if (node.type === 'TEXT') await loadFontsForTextNode(node);
  const paint = imagePaint(args);
  fills[args.index === undefined ? 0 : args.index] = paint;
  node.fills = fills;
  return { nodeId: node.id, imageHash: paint.imageHash, scaleMode: paint.scaleMode };
}
async function originalImage(args) {
  const node = await getTarget(args.nodeId);
  check(Array.isArray(node.fills), '没有图片填充');
  const paint = args.index === undefined ? node.fills.find(p => p.type === 'IMAGE') : node.fills[args.index];
  check(paint && paint.type === 'IMAGE' && paint.imageHash, '未找到原图');
  const image = figma.getImageByHash(paint.imageHash);
  check(image, '图片不可用');
  const bytes = await image.getBytesAsync();
  const format = imageFormat(bytes);
  check(bytes.length <= 16777216, '原图超过 16 MiB');
  return Object.assign({ nodeId: node.id, name: node.name, format, mimeType: 'image/' + (format === 'JPG' ? 'jpeg' : format.toLowerCase()),
    base64: figma.base64Encode(bytes) }, await image.getSizeAsync());
}
async function imageBatch(args, replace) {
  const items = list(args.items, 50);
  check(items.reduce((sum, i) => sum + (i && typeof i.imageBase64 === 'string' ? i.imageBase64.length : 0), 0) <= 22372000, '图片总量超过 16 MiB');
  const results = [];
  const scope = args.parentId ? await containerFor(args.parentId) : figma.currentPage;
  let x = args.x || 0;
  for (const item of items) {
    try {
      if (replace) {
        let nodeId = item.nodeId;
        if (!nodeId) {
          const name = requiredString(item.name, 'name');
          const matches = scope.findAll(n => n.name === name && 'fills' in n);
          check(matches.length === 1, '需要唯一同名图层：' + name);
          nodeId = matches[0].id;
        }
        results.push(await setImage(Object.assign({}, item, { nodeId })));
      } else {
        const paint = imagePaint(item);
        const size = await figma.getImageByHash(paint.imageHash).getSizeAsync();
        const options = Object.assign({}, size, { x, y: args.y || 0, parentId: args.parentId }, item, { fills: [paint] });
        results.push(await createGraphic(options, () => figma.createRectangle()));
        x = options.x + options.width + (args.gap === undefined ? 16 : args.gap);
      }
    } catch (error) { results.push({ error: String(error.message || error) }); }
  }
  return { results, failed: results.filter(r => r.error).length };
}

async function arrangeNodes(args) {
  const nodes = await targets(args.nodeIds, true);
  check(nodes.length >= 2 && (!nodes[0].parent.layoutMode || nodes[0].parent.layoutMode === 'NONE' ||
    nodes.every(n => n.layoutPositioning === 'ABSOLUTE')), '需要至少两个可自由定位的同级图层');
  const modes = ['LEFT','CENTER_X','RIGHT','DISTRIBUTE_X','TOP','CENTER_Y','BOTTOM','DISTRIBUTE_Y'];
  const index = modes.indexOf(args.mode);
  check(index >= 0, '无效对齐模式');
  const axis = index < 4 ? 'x' : 'y', size = index < 4 ? 'width' : 'height';
  const start = Math.min(...nodes.map(n => n[axis]));
  const end = Math.max(...nodes.map(n => n[axis] + n[size]));
  const gap = (end - start - nodes.reduce((v,n) => v+n[size],0)) / (nodes.length - 1);
  let cursor = start;
  for (const n of nodes.sort((a,b) => a[axis]-b[axis])) {
    n[axis] = index % 4 === 3 ? cursor : start + (end - start - n[size]) * (index % 4) / 2;
    cursor += n[size] + gap;
  }
  return nodes.map(n => serializeNode(n, 0));
}
async function restructure(action, args) {
  const nodes = await targets(args.nodeIds, action !== 'move' && action !== 'clone');
  if (!args.parentId && action === 'move') check(nodes.every(n => n.parent === nodes[0].parent), '跨父级移动请指定 parentId');
  const parent = args.parentId ? await containerFor(args.parentId) : nodes[0].parent;
  const index = args.index;
  if (index !== undefined) check(Number.isInteger(index) && index >= 0 && index <= parent.children.length, '无效层级序号');
  if (action === 'clone' || action === 'move') {
    for (let p = parent; p; p = p.parent) check(!nodes.includes(p), '不能移入自身或后代');
    const results = [];
    for (const source of nodes) {
      const node = action === 'clone' ? source.clone() : source;
      try {
        if (index !== undefined) parent.insertChild(Math.min(parent.children.length, index + results.length), node);
        else if (args.parentId || action === 'move') parent.appendChild(node);
        if (args.dx) node.x += args.dx;
        if (args.dy) node.y += args.dy;
        results.push(serializeNode(node, 0));
      } catch (e) {
        if (action === 'clone') node.remove();
        throw e;
      }
    }
    return results;
  }
  if (action === 'ungroup') {
    check(nodes.every(n => n.type === 'GROUP'), '需要组节点');
    return nodes.map(n => figma.ungroup(n).map(c => c.id));
  }
  if (action === 'variants') check(nodes.every(n => n.type === 'COMPONENT' && !n.remote), '需要本地主组件');
  const methods = new Map([['variants','combineAsVariants'],['group','group'],['UNION','union'],
    ['SUBTRACT','subtract'],['INTERSECT','intersect'],['EXCLUDE','exclude']]);
  check(methods.has(action) && (action === 'group' || nodes.length >= 2), '无效操作或图层数量不足');
  const result = figma[methods.get(action)](nodes, parent, index);
  if (args.name) result.name = args.name;
  return serializeNode(result, 1);
}

async function pages(args) {
  if (args.action === 'list') return figma.root.children.map(p => ({ id:p.id, name:p.name, active:p === figma.currentPage }));
  let page = figma.root.children.find(p => p.id === args.pageId);
  if (args.action === 'create') {
    requiredString(args.name, 'name');
    page = figma.createPage();
    page.name = args.name;
  } else {
    check(page, '页面不存在');
    if (args.action === 'switch') await figma.setCurrentPageAsync(page);
    else if (args.action === 'rename') page.name = requiredString(args.name, 'name');
    else if (args.action === 'duplicate') {
      await page.loadAsync();
      page = page.clone();
      if (args.name) page.name = args.name;
    } else throw new Error('无效页面操作');
  }
  return { id: page.id, name: page.name, active: page === figma.currentPage };
}

async function designContext(args, variablesOnly) {
  const roots = args.nodeId ? [await getTarget(args.nodeId)] : figma.currentPage.selection;
  check(roots.length, '请先选择图层或传入 nodeId');
  const depth = args.depth === undefined ? 6 : args.depth;
  check(Number.isInteger(depth) && depth >= 0 && depth <= 32, 'depth 应为 0 到 32');
  const mode = args.mode || 'full';
  check(['compact','full','code'].includes(mode), '无效读取模式');
  const stack = roots.map(node => ({ node, level:0 })).reverse();
  const seen = new Set(), entries = [];
  while (stack.length) {
    const { node, level } = stack.pop();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    check(seen.size <= 20000, '范围过大，请降低 depth 或选择子树');
    entries.push({ node, level });
    if (level < depth && 'children' in node) {
      const children = node.children;
      for (let i = children.length - 1; i >= 0; --i) stack.push({ node:children[i], level:level+1 });
    }
  }
  const result = paginate(entries, args);
  const variableIds = new Set(), styleIds = new Set();
  function collect(value) {
    if (!value || typeof value !== 'object') return;
    if (value.type === 'VARIABLE_ALIAS') variableIds.add(value.id);
    else for (const k of Object.keys(value)) collect(value[k]);
  }
  const items = [];
  for (const { node, level } of result.items) {
    const info = Object.assign(serializeNode(node, 0), { parentId: node.parent.id, level, childCount: node.children ? node.children.length : 0 });
    if (mode !== 'compact' || variablesOnly) {
      Object.assign(info, pickFields(node, layoutKeys + ' ' + visualKeys + ' ' + typeKeys +
        ' absoluteBoundingBox relativeTransform strokes fontName fillStyleId strokeStyleId effectStyleId textStyleId gridStyleId variantProperties componentProperties resolvedVariableModes reactions hasMissingFont'));
      if (node.type === 'INSTANCE') {
        const main = await node.getMainComponentAsync();
        if (main) {
          info.component = assetInfo(main);
          if (main.getPluginData) info.mapping = JSON.parse(main.getPluginData('codeMapping') || 'null');
        }
      }
      if (node.type === 'TEXT') info.runs = node.getStyledTextSegments(['fontName','fontSize','lineHeight','letterSpacing','fills','textStyleId','fillStyleId','textDecoration','textCase']);
      if (mode === 'code' && typeof node.getCSSAsync === 'function') info.css = await node.getCSSAsync();
      collect(info);
      for (const part of [info].concat(info.runs || [])) {
        for (const k of ['fillStyleId','strokeStyleId','effectStyleId','textStyleId','gridStyleId']) if (part[k]) styleIds.add(part[k]);
      }
    }
    items.push(variablesOnly ? { id:node.id, boundVariables:node.boundVariables } : info);
  }
  const styles = [], variables = [];
  for (const id of styleIds) {
    const style = await figma.getStyleByIdAsync(id);
    if (style) {
      styles.push(styleInfo(style));
      collect(style.boundVariables);
    }
  }
  for (const id of variableIds) {
    const v = await figma.variables.getVariableByIdAsync(id);
    if (v) {
      variables.push(variableInfo(v));
      collect(v.valuesByMode);
    }
  }
  return Object.assign(result, { items, styles, variables });
}
function styleInfo(style) {
  return pickFields(style, 'id name key type remote description paints effects layoutGrids fontName fontSize lineHeight letterSpacing textDecoration textCase boundVariables');
}
async function localStyles() {
  const groups = await Promise.all(['Paint','Text','Effect','Grid'].map(kind => figma['getLocal' + kind + 'StylesAsync']()));
  return [].concat(...groups);
}
async function searchSystem(args) {
  const styles = await localStyles();
  const vars = await figma.variables.getLocalVariablesAsync();
  const components = figma.currentPage.findAllWithCriteria({ types:['COMPONENT','COMPONENT_SET'] });
  const items = styles.map(styleInfo).concat(vars.map(variableInfo), components.map(assetInfo));
  if (args.includeLibrary) {
    const libs = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
    for (const lib of libs) {
      if (args.collectionKey && lib.key !== args.collectionKey) continue;
      if (!args.collectionKey) items.push(lib);
      else items.push(...await figma.teamLibrary.getVariablesInLibraryCollectionAsync(lib.key));
    }
  }
  return paginate(items.filter(i => contains(i.name, args.name)), args);
}
async function editStyle(args) {
  const kinds = new Map([['PAINT','Paint'],['TEXT','Text'],['EFFECT','Effect'],['GRID','Grid']]);
  if (args.action === 'apply') {
    const style = await figma.getStyleByIdAsync(requiredString(args.styleId,'styleId'));
    const types = { fill:'PAINT', stroke:'PAINT', effect:'EFFECT', text:'TEXT', grid:'GRID' };
    check(style && types[args.field] === style.type, '样式与目标字段不匹配');
    const nodes = await targets(args.nodeIds);
    const method = 'set' + args.field[0].toUpperCase() + args.field.slice(1) + 'StyleIdAsync';
    check(nodes.every(n => typeof n[method] === 'function'), '图层不支持此样式');
    for (const n of nodes) {
      if (n.type === 'TEXT') await loadFontsForTextNode(n);
      await n[method](style.id);
    }
    return { ids:nodes.map(n => n.id), styleId:style.id };
  }
  const create = args.action === 'create';
  check(create ? kinds.has(args.kind) : args.action === 'update', '无效样式操作');
  if (create) requiredString(args.name, 'name');
  const style = create ? figma['create' + kinds.get(args.kind) + 'Style']() : await figma.getStyleByIdAsync(requiredString(args.styleId,'styleId'));
  check(style && !style.remote, '需要本地样式');
  try {
    const patch = pickFields(args,'name description paints effects layoutGrids fontName fontSize lineHeight letterSpacing textCase textDecoration');
    check(Object.keys(patch).every(k => k in style), '样式属性不匹配');
    if (patch.fontName) await figma.loadFontAsync(patch.fontName);
    Object.assign(style,patch);
    return styleInfo(style);
  } catch (e) {
    if (create) style.remove();
    throw e;
  }
}
async function drawDiagram(args) {
  check(figma.editorType === 'figjam', '仅适用于 FigJam');
  const boxes = list(args.nodes), edges = args.edges || [];
  const keys = new Set(boxes.map(b => requiredString(b.key,'key')));
  check(keys.size === boxes.length && Array.isArray(edges) && edges.length <= 200 &&
    edges.every(e => keys.has(e.from) && keys.has(e.to)), '节点 key 重复或连线端点无效');
  const created = [], map = new Map();
  try {
    for (const b of boxes) {
      const n = figma.createShapeWithText();
      created.push(n);
      map.set(b.key, n);
      n.shapeType = b.shapeType || 'ROUNDED_RECTANGLE';
      n.x = b.x;
      n.y = b.y;
      if (n.text.fontName !== figma.mixed) await figma.loadFontAsync(n.text.fontName);
      n.text.characters = b.text || b.key;
    }
    for (const e of edges) {
      const n = figma.createConnector();
      created.push(n);
      n.connectorStart = { endpointNodeId:map.get(e.from).id, magnet:'AUTO' };
      n.connectorEnd = { endpointNodeId:map.get(e.to).id, magnet:'AUTO' };
      if (e.label) {
        if (n.text.fontName !== figma.mixed) await figma.loadFontAsync(n.text.fontName);
        n.text.characters = e.label;
      }
    }
    return created.map(n => n.id);
  } catch (e) {
    for (const n of created.reverse()) if (!n.removed) n.remove();
    throw e;
  }
}

const batchActions = new Set([
  'create_frame','create_shape','create_vector','create_text','import_svg','set_image_fill',
  'set_auto_layout','update_node','clone_nodes','move_nodes','group_nodes','ungroup_nodes',
  'align_nodes','boolean_operation','set_mask','create_component','create_variants',
  'edit_component_properties','edit_instance','edit_style','edit_variable','bind_variable',
  'set_variable_mode','set_reactions'
]);
async function runBatch(args, readOnly) {
  const steps = list(args.operations);
  const refs = new Map();
  const plans = [];
  function resolve(data) {
    if (typeof data === 'string' && /^\$[a-zA-Z][\w-]*$/.test(data)) {
      const id = refs.get(data.slice(1));
      check(id, '引用不存在或上一步未返回单个 ID：' + data);
      return id;
    }
    return data;
  }
  function linked(input) {
    const out = Object.assign(Object.create(null), input);
    for (const k of ['nodeId','parentId','componentId','instanceId','styleId','variableId','collectionId','modeId','aliasId']) {
      if (k in out) out[k] = resolve(out[k]);
    }
    if (out.nodeIds) out.nodeIds = list(out.nodeIds).map(resolve);
    return out;
  }
  for (const step of steps) {
    check(step && batchActions.has(step.action) && step.args && typeof step.args === 'object' && !Array.isArray(step.args), '批量操作需要允许的 action 和 args 对象');
    check(!('bridgeId' in step.args) && !('output' in step.args), '批量操作不能切换文件或输出路径');
    const idActions = ['update_node','set_auto_layout','set_image_fill','set_mask','set_reactions','create_component','edit_component_properties','bind_variable','set_variable_mode'];
    if (idActions.includes(step.action)) requiredString(step.args.nodeId, 'nodeId');
    if (['clone_nodes','move_nodes','group_nodes','ungroup_nodes','align_nodes','boolean_operation','create_variants'].includes(step.action)) list(step.args.nodeIds);
    linked(step.args);
    if (step.ref !== undefined) {
      check(typeof step.ref === 'string' && /^[a-zA-Z][\w-]*$/.test(step.ref) && !refs.has(step.ref), '无效或重复引用');
      const multiple = ['clone_nodes', 'move_nodes', 'align_nodes'].includes(step.action) && step.args.nodeIds.length !== 1;
      refs.set(step.ref, !multiple && step.action !== 'ungroup_nodes' &&
        !(step.action === 'edit_style' && step.args.action === 'apply'));
    }
    plans.push({ action:step.action, ref:step.ref, targets:pickFields(step.args,'nodeId nodeIds parentId instanceId styleId variableId collectionId') });
  }
  if (args.dryRun !== false) return { dryRun:true, plans, checked:'仅检查动作、顺序及引用，未验证 Figma 节点或权限' };
  refs.clear();
  const results = [];
  figma.commitUndo();
  try {
    for (const step of steps) {
      try {
        const result = await executeTool('figma_' + step.action, linked(step.args), readOnly, true);
        if (step.ref) {
          const item = Array.isArray(result) && result.length === 1 ? result[0] : result;
          const id = item.id || item.nodeId || item.modeId;
          if (id) refs.set(step.ref, id);
        }
        results.push({ action:step.action, result });
      } catch (e) {
        results.push({ action:step.action, error:String(e.message || e) });
        if (args.continueOnError !== true) break;
      }
    }
  } finally { figma.commitUndo(); pushMeta(); }
  return { results, failed:results.filter(r => r.error).length, skipped:steps.length-results.length };
}
async function exportBatch(args) {
  const ids = list(args.nodeIds || figma.currentPage.selection.map(n => n.id), 50);
  const results = [];
  let total = 0;
  for (const nodeId of ids) {
    try {
      check(typeof nodeId === 'string' && nodeId.trim(), '无效导出图层 ID');
      const result = await executeTool('figma_export_image', Object.assign({}, args, {nodeId}), true);
      total += (result.base64 || result.svg).length;
      check(total <= (args.output === 'file' ? 23000000 : 4000000), '批量导出过大，请分批操作');
      results.push(result);
    } catch (e) { results.push({ nodeId, error:String(e.message || e) }); }
  }
  return { results, failed:results.filter(r => r.error).length };
}
async function componentProperty(args) {
  const node = await getTarget(args.nodeId);
  check(['COMPONENT','COMPONENT_SET'].includes(node.type) && !node.remote, '需要本地主组件或组件集');
  const name = requiredString(args.name, 'name');
  if (args.action === 'add') return { name:node.addComponentProperty(name, args.type, args.defaultValue) };
  check(args.action === 'edit', '无效组件属性操作');
  const patch = pickFields(args, 'defaultValue preferredValues');
  if (args.newName) patch.name = args.newName;
  return { name:node.editComponentProperty(name, patch) };
}
async function shape(args) {
  const factories = new Map([['RECTANGLE','createRectangle'],['ELLIPSE','createEllipse'],['LINE','createLine'],
    ['POLYGON','createPolygon'],['STAR','createStar']]);
  check(factories.has(args.type), '无效形状');
  return createGraphic(args, () => figma[factories.get(args.type)]());
}
async function vectorGraphic(args) {
  const paths = list(args.paths);
  return createGraphic(args, () => {
    const node = figma.createVector();
    try { node.vectorPaths = paths; } catch (e) { node.remove(); throw e; }
    return node;
  });
}
async function importSVG(args) {
  const svg = requiredString(args.svg, 'svg');
  check(svg.length <= 4000000 && /<svg\b/i.test(svg) && !/<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|\bon\w+\s*=|(?:href\s*=\s*["']|url\(\s*["']?)\s*(?:https?:|\/\/|file:|javascript:)/i.test(svg), '需要不含脚本和外部资源的 SVG');
  return createGraphic(args, () => figma.createNodeFromSvg(svg));
}
async function getDiagram(args) {
  check(figma.editorType === 'figjam', '仅适用于 FigJam');
  const nodes = figma.currentPage.findAllWithCriteria({types:['SHAPE_WITH_TEXT','CONNECTOR','STICKY','TEXT']});
  const result = paginate(nodes, args);
  result.items = result.items.map(n => Object.assign(pickFields(n,'id type name x y width height shapeType connectorStart connectorEnd'), { text:n.text ? n.text.characters : n.characters }));
  return result;
}
async function setReactions(args) {
  const node = await getTarget(args.nodeId);
  check(typeof node.setReactionsAsync === 'function' && Array.isArray(args.reactions), '需要可设置原型交互的图层和 reactions 数组');
  await node.setReactionsAsync(args.reactions);
  return { id:node.id, reactions:node.reactions };
}
async function listFonts(args) {
  const fonts = await figma.listAvailableFontsAsync();
  return paginate(fonts.map(f => f.fontName).filter(f => contains(f.family + ' ' + f.style, args.name)), args);
}
async function makeComponent(args) {
  const node = await getTarget(args.nodeId);
  const result = figma.createComponentFromNode(node);
  if (args.name) result.name = args.name;
  return serializeNode(result, 1);
}
async function setLayout(args) {
  const node = await getTarget(args.nodeId);
  const patch = layoutPatch(args);
  check(Object.keys(patch).length, '请提供布局参数');
  planProperties(node, patch)();
  return serializeNode(node, 0);
}
async function mask(args) {
  const node = await getTarget(args.nodeId);
  check(typeof args.isMask === 'boolean' && 'isMask' in node, '需要支持蒙版的图层及 isMask');
  node.isMask = args.isMask;
  if (args.maskType) node.maskType = args.maskType;
  return { id:node.id, isMask:node.isMask };
}

async function importLayout(args) {
  const layers = list(args.layers, 401);
  const parent = await containerFor(args.parentId);
  const created = [];
  const font = await loadBestFont();
  let bold = font;
  if (layers.some(l => l.bold)) {
    try {
      const candidate = { family:font.family, style:'Bold' };
      await figma.loadFontAsync(candidate);
      bold = candidate;
    } catch {}
  }
  try {
    for (const layer of layers) {
      const first = !created.length;
      const container = first ? parent : created[layer.parent];
      check(container && typeof container.appendChild === 'function' && (!first || layer.parent === -1), '无效网页父级');
      const text = typeof layer.text === 'string';
      const n = text ? figma.createText() : figma.createFrame();
      created.push(n);
      container.appendChild(n);
      n.name = first ? args.name || 'HTML' : layer.name;
      if (text) {
        n.fontName = layer.bold ? bold : font;
        n.fontSize = layer.fontSize;
        if (layer.lineHeight) n.lineHeight = {unit:'PIXELS',value:layer.lineHeight};
        n.characters = layer.text;
        n.textAutoResize = 'NONE';
      } else {
        n.clipsContent = false;
        n.cornerRadius = layer.cornerRadius;
      }
      n.fills = layer.fills;
      n.opacity = layer.opacity;
      n.resize(Math.max(1,layer.width),Math.max(1,layer.height));
      n.x = first ? args.x || 0 : layer.x;
      n.y = first ? args.y || 0 : layer.y;
    }
    return { id:created[0].id, count:created.length };
  } catch (e) {
    for (const n of created.reverse()) if (!n.removed) n.remove();
    throw e;
  }
}
async function componentMap(args) {
  let node = await getTarget(args.nodeId);
  if (node.type === 'INSTANCE' && args.action === 'get') node = await node.getMainComponentAsync();
  check(node && ['COMPONENT','COMPONENT_SET'].includes(node.type), '需要组件或组件集');
  if (args.action === 'set') {
    check(!node.remote, '需要本地组件');
    const value = JSON.stringify({ source:requiredString(args.source,'source'), symbol:requiredString(args.symbol,'symbol'), props:args.props });
    check(value.length <= 16000, '映射超过 16000 字符');
    node.setPluginData('codeMapping', value);
  } else check(args.action === 'get', '无效映射操作');
  return { nodeId:node.id, mapping:JSON.parse(node.getPluginData('codeMapping') || 'null') };
}

async function motionContext(args) {
  const node = await getTarget(args.nodeId);
  check('timelines' in node, '当前 Figma 版本或图层不支持 Motion');
  const result = pickFields(node, 'id name animations animationStyles manualKeyframeTracks timelines');
  if (args.includeStyles && figma.motion) result.available = figma.motion.figmaAnimationStyles();
  return result;
}
async function editMotion(args) {
  const node = await getTarget(args.nodeId);
  check(typeof node.applyManualKeyframeTrack === 'function', '当前 Figma 版本或图层不支持 Motion');
  if (args.action === 'track') {
    check(args.field && args.track, '需要 field 和 track');
    let last = -1;
    for (const frame of list(args.track.keyframes, 500)) {
      const t = frame.timelinePosition;
      check(Number.isFinite(t) && t >= 0 && t > last && frame.value, '关键帧时间（秒）必须非负且递增');
      last = t;
    }
    node.applyManualKeyframeTrack(args.field, args.track);
  } else if (args.action === 'duration') {
    check(Number.isFinite(args.duration) && args.duration > 0, '时长必须为正数');
    check(node.timelines.some(t => t.id === args.timelineId), '时间轴不属于当前图层');
    node.setTimelineDuration(args.timelineId, args.duration);
  } else if (args.action === 'style') {
    return { nodeId: node.id, appliedId:node.applyAnimationStyle(requiredString(args.styleId, 'styleId'), args.options) };
  } else throw Error('无效动画操作');
  return motionContext(args);
}
async function videoExport(args) {
  const node = await getTarget(args.nodeId);
  check(node.type === 'FRAME' && node.parent.type === 'PAGE', '请指定直接位于页面中的顶层动画画板');
  check('timelines' in node, '当前 Figma 版本不支持动画导出');
  const format = args.format || 'MP4';
  check(['MP4','WEBM','GIF'].includes(format), '需要 MP4、WEBM 或 GIF');
  const settings = { format };
  if (args.fps !== undefined) {
    check((format === 'GIF' ? [8,12,15,24,30] : [12,24,30,60]).includes(args.fps), '不支持该帧率');
    settings.fps = args.fps;
  }
  if (args.scale !== undefined) {
    check([0.5,0.75,1,1.5,2,3,4].includes(args.scale), '不支持该导出倍率');
    settings.constraint = { type:'SCALE', value:args.scale };
  }
  if (args.quality && format !== 'GIF') settings.quality = args.quality;
  if (format === 'GIF' && args.loopCount !== undefined) settings.loopCount = args.loopCount;
  const bytes = await node.exportAsync(settings);
  check(bytes.length && bytes.length <= 16777216, '导出为空或超过 16 MiB，请降低倍率或帧率');
  check(args.output === 'file' || bytes.length <= 512000, '请使用支持 output=file 的新版内核保存视频');
  return { nodeId:node.id, name:node.name, format, mimeType:format === 'GIF' ? 'image/gif' : 'video/' + format.toLowerCase(), base64:figma.base64Encode(bytes) };
}
async function videoFill(args) {
  const node = await getTarget(args.nodeId);
  check('fills' in node && typeof figma.createVideoAsync === 'function', '当前版本或节点不支持视频填充');
  const data = requiredString(args.videoBase64, 'videoBase64');
  check(data.length <= 22369624, '视频超过 16 MiB');
  const bytes = figma.base64Decode(data);
  check(bytes.length && bytes.length <= 16777216, '无效视频大小');
  const scaleMode = args.scaleMode || 'FIT';
  check(['FIT','FILL'].includes(scaleMode), 'scaleMode 需要 FIT 或 FILL');
  if (node.type === 'TEXT') await loadFontsForTextNode(node);
  const video = await figma.createVideoAsync(bytes);
  node.fills = [{type:'VIDEO',videoHash:video.hash,scaleMode}];
  return {nodeId:node.id,videoHash:video.hash};
}
async function shaders(args, apply) {
  check(typeof figma.listAvailableShaders === 'function', '当前 Figma 版本不支持 Shader');
  const available = await figma.listAvailableShaders();
  if (!apply) return paginate(available.filter(s => (!args.importedOnly || s.imported) && contains(s.name, args.name))
    .map(s => pickFields(s,'id name type imported propertyDefinitions')), args);
  const node = await getTarget(args.nodeId);
  const shader = available.find(s => s.id === args.shaderId);
  check(shader, '找不到可用 Shader');
  const field = shader.type === 'effect' ? 'effects' : 'fills';
  check(Array.isArray(node[field]), '无法向该图层追加 Shader');
  if (node.type === 'TEXT') await loadFontsForTextNode(node);
  if (!shader.imported) await figma.importShaderById(shader.id);
  const item = { type:'SHADER', id:shader.id, visible:true, properties:args.properties || {} };
  node[field] = node[field].concat(item);
  return {nodeId:node.id, shaderId:shader.id, field};
}

async function executeTool(tool, args, readOnly, inBatch = false) {
  const preview = (tool === 'figma_code_mapping' && args.action === 'get') ||
    (tool === 'figma_batch_operations' && args.dryRun !== false) ||
    (tool === 'figma_manage_pages' && args.action === 'list') || (tool === 'figma_replace_text_color' || tool === 'figma_batch_rename') && args.dryRun !== false;
  if (readOnly && ((WRITE_TOOLS.has(tool) && !preview) || (DELETE_TOOLS.has(tool) && args.dryRun === false))) {
    throw new Error('当前已开启「只读保护模式」，已拦截写入操作。如需允许 AI 修改画布，请在 FigCN Bridge 面板关闭只读保护。');
  }

  switch (tool) {
    case 'figma_delete_nodes':
    case 'figma_delete_variable':
    case 'figma_delete_variable_collection':
      return deleteTargets(tool, args);
    case 'figma_code_mapping': return componentMap(args);
    case 'figma_html_to_figma': return importLayout(args);
    case 'figma_get_motion_context': return motionContext(args);
    case 'figma_edit_motion': return editMotion(args);
    case 'figma_list_shaders': return shaders(args, false);
    case 'figma_apply_shader': return shaders(args, true);
    case 'figma_export_video': return videoExport(args);
    case 'figma_set_video_fill': return videoFill(args);
    case 'figma_list_fonts': return listFonts(args);
    case 'figma_get_design_context': return designContext(args, false);
    case 'figma_get_variable_defs': return designContext(args, true);
    case 'figma_search_design_system': return searchSystem(args);
    case 'figma_get_image_source': return originalImage(args);
    case 'figma_batch_export': return exportBatch(args);
    case 'figma_import_images': return imageBatch(args, false);
    case 'figma_replace_images': return imageBatch(args, true);
    case 'figma_import_svg': return importSVG(args);
    case 'figma_create_shape': return shape(args);
    case 'figma_create_vector': return vectorGraphic(args);
    case 'figma_set_auto_layout': return setLayout(args);
    case 'figma_align_nodes': return arrangeNodes(args);
    case 'figma_clone_nodes': return restructure('clone', args);
    case 'figma_move_nodes': return restructure('move', args);
    case 'figma_group_nodes': return restructure('group', args);
    case 'figma_ungroup_nodes': return restructure('ungroup', args);
    case 'figma_create_variants': return restructure('variants', args);
    case 'figma_boolean_operation':
      check(['UNION','SUBTRACT','INTERSECT','EXCLUDE'].includes(args.operation), '无效布尔运算');
      return restructure(args.operation, args);
    case 'figma_set_mask': return mask(args);
    case 'figma_create_component': return makeComponent(args);
    case 'figma_edit_component_properties': return componentProperty(args);
    case 'figma_detach_instance': return serializeNode((await getTarget(args.nodeId, 'INSTANCE')).detachInstance(), 1);
    case 'figma_manage_pages': return pages(args);
    case 'figma_set_reactions': return setReactions(args);
    case 'figma_edit_style': return editStyle(args);
    case 'figma_save_version': return figma.saveVersionHistoryAsync(requiredString(args.title, 'title'), args.description);
    case 'figma_get_figjam': return getDiagram(args);
    case 'figma_generate_diagram': return drawDiagram(args);
    case 'figma_batch_operations': return runBatch(args, readOnly);
    case 'figma_get_status': {
      return {
        connected: true, bridgeVersion: BRIDGE_VERSION, protocol: 1,
        capabilities: ['rangeFills', 'textColorPreview', 'designAudit', 'components', 'variables', 'pagePagination', 'imageFill', 'designContext', 'batchOperations', 'imageSource', 'typography', 'diagram'],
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
    case 'figma_set_image_fill': return setImage(args);
    case 'figma_import_asset': {
      const key = requiredString(args.key, 'key');
      try {
        if (args.kind === 'STYLE') return styleInfo(await figma.importStyleByKeyAsync(key));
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
      check(['PNG','SVG','JPG','PDF'].includes(format), '格式应为 PNG、JPG、SVG 或 PDF');
      const scale = args.scale === undefined ? 1 : args.scale;
      if (['PNG','JPG'].includes(format) && (!Number.isFinite(scale) || scale < 0.5 || scale > 2)) throw new Error('PNG 倍率应为 0.5 到 2');
      const bytes = await node.exportAsync(['SVG','PDF'].includes(format) ? { format } :
        { format, constraint: { type: 'SCALE', value: scale } });
      const file = args.output === 'file';
      if (bytes.length > 16 * 1024 * 1024) throw new Error('导出超过 16 MiB，请缩小节点范围或降低 PNG 倍率');
      if (!file && bytes.length > (format === 'SVG' ? 48000 : 512000)) {
        throw new Error('导出内容过大，请使用支持 output=file 的新版 FigCN 内核保存到本地，或缩小节点范围');
      }
      const result = { nodeId: node.id, name: node.name, width: roundNum(node.width),
        height: roundNum(node.height), format, mimeType: ({ PNG:'image/png', SVG:'image/svg+xml', JPG:'image/jpeg', PDF:'application/pdf' })[format] };
      if (format === 'SVG' && !file) {
        result.svg = decodeURIComponent(Array.from(bytes, b => '%' + ('0' + b.toString(16)).slice(-2)).join(''));
      } else {
        result.base64 = figma.base64Encode ? figma.base64Encode(bytes) : uint8ToBase64(bytes);
      }
      return result;
    }

    case 'figma_create_frame': {
      const parent = await containerFor(args.parentId);
      const root = parent === figma.currentPage;
      const options = Object.assign({ name:'AI Frame', width:375, height:200 }, args);
      if (root && args.x === undefined) options.x = Math.round(figma.viewport.center.x - options.width / 2);
      if (root && args.y === undefined) options.y = Math.round(figma.viewport.center.y - options.height / 2);
      const created = await createGraphic(options, () => figma.createFrame());
      const frame = await getTarget(created.id);
      if (!inBatch) {
        figma.currentPage.selection = [frame];
        figma.viewport.scrollAndZoomIntoView([frame]);
        pushMeta();
      }
      return serializeNode(frame, 1, 0);
    }

    case 'figma_create_text': {
      const textStr = String(args.text || '');
      const parent = await containerFor(args.parentId);
      const font = args.fontName || await loadBestFont();
      if (args.fontName) await figma.loadFontAsync(font);
      const textNode = figma.createText();
      try {
        parent.appendChild(textNode);
        textNode.fontName = font;
        textNode.characters = textStr;
        if (args.name) textNode.name = args.name;
        if (args.color) {
          const paint = parseHexToPaint(args.color);
          check(paint, '无效文本颜色');
          textNode.fills = [paint];
        }
        const apply = await prepareTypography(textNode, args, textStr);
        apply();
        if (args.x !== undefined) textNode.x = args.x;
        else if (parent === figma.currentPage) textNode.x = Math.round(figma.viewport.center.x);
        if (args.y !== undefined) textNode.y = args.y;
        else if (parent === figma.currentPage) textNode.y = Math.round(figma.viewport.center.y);
      } catch (e) {
        textNode.remove();
        throw e;
      }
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
      check(!args.rangeFills || !args.textStyles, 'rangeFills 和 textStyles 请分步设置');
      const applyProperties = planProperties(node, args);
      const applyType = await prepareTypography(node, args, typeof args.text === 'string' ? args.text : node.characters);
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
      if (ranges.length || (node.type === 'TEXT' && (args.fills || args.fill || args.strokePaints || changes.fills || changes.strokes))) await loadRangeFonts(node, new Map());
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
      applyProperties();
      applyType();

      return serializeNode(node, 1, 0);
    }

    case 'figma_batch_set_text': {
      const updates = Array.isArray(args.updates) ? args.updates : [];
      if (!updates.length) throw new Error('updates 列表不能为空');
      const ids = new Set();
      for (const item of updates) {
        const id = item && typeof item.nodeId === 'string' && item.nodeId.trim();
        check(id && typeof item.text === 'string', '每项需要 nodeId 和字符串 text，清空请显式传空字符串');
        check(!ids.has(id), '重复的 nodeId：' + id);
        ids.add(id);
      }
      const succeeded = [];
      const failed = [];
      for (const item of updates) {
        const nodeId = item.nodeId.trim();
        try {
          const node = await figma.getNodeByIdAsync(nodeId);
          if (!node || node.type !== 'TEXT') {
            failed.push({ nodeId, error: '节点不存在或不是文本图层' });
            continue;
          }
          const previous = node.characters;
          await loadFontsForTextNode(node);
          check(!node.removed && node.characters === previous, '文字已被其他操作修改，请读回后确认');
          node.characters = item.text;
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
