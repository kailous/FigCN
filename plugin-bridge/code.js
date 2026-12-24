// FigCN Bridge — 官方 Figma Plugin API 轻量桥接执行器
const FULL_SIZE = { width: 312, height: 404 };
const MINI_SIZE = { width: 216, height: 48 };
figma.showUI(__html__, { width: FULL_SIZE.width, height: FULL_SIZE.height, themeColors: true });

function dockToSide(side) {
  if (typeof figma.ui.reposition !== 'function') return;
  try {
    // 贴靠画布左侧或右侧边缘（相对视口偏移）
    const vp = figma.viewport.bounds;
    if (side === 'left') {
      figma.ui.reposition(16, 76);
    } else if (side === 'right' && vp) {
      figma.ui.reposition(Math.max(20, Math.round(figma.viewport.bounds.width || 1000)), 76);
    }
  } catch {}
}

const WRITE_TOOLS = new Set([
  'figma_create_frame',
  'figma_create_text',
  'figma_update_node',
  'figma_batch_set_text',
]);

function pushMeta() {
  figma.ui.postMessage({
    type: 'meta-update',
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

// ==================== 10 个核心 MCP 工具实现 ====================

async function executeTool(tool, args, readOnly) {
  if (readOnly && WRITE_TOOLS.has(tool)) {
    throw new Error('当前已开启「只读保护模式」，已拦截写入操作。如需允许 AI 修改画布，请在 FigCN Bridge 面板关闭只读保护。');
  }

  switch (tool) {
    case 'figma_get_status': {
      return {
        connected: true,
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

    case 'figma_get_page_structure': {
      const depth = Math.max(1, Math.min(4, Number(args.depth || 2)));
      return {
        fileName: figma.root.name,
        pageId: figma.currentPage.id,
        pageName: figma.currentPage.name,
        children: figma.currentPage.children.map((n) => serializeNode(n, depth, 0)),
      };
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

      return {
        collections: collections.map((c) => ({
          id: c.id,
          name: c.name,
          modes: c.modes,
        })),
        variables: variables.slice(0, 200).map((v) => ({
          id: v.id,
          name: v.name,
          resolvedType: v.resolvedType,
          valuesByMode: v.valuesByMode,
        })),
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
      const format = String(args.format || 'PNG').toUpperCase() === 'SVG' ? 'SVG' : 'PNG';
      if (format === 'SVG') {
        const bytes = await node.exportAsync({ format: 'SVG' });
        const svgText = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
        return {
          nodeId: node.id,
          name: node.name,
          format: 'SVG',
          mimeType: 'image/svg+xml',
          svg: svgText,
        };
      }
      const scale = Math.max(0.5, Math.min(2, Number(args.scale || 1)));
      const bytes = await node.exportAsync({
        format: 'PNG',
        constraint: { type: 'SCALE', value: scale },
      });
      return {
        nodeId: node.id,
        name: node.name,
        width: 'width' in node ? roundNum(node.width) : undefined,
        height: 'height' in node ? roundNum(node.height) : undefined,
        format: 'PNG',
        mimeType: 'image/png',
        base64: uint8ToBase64(bytes),
      };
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

    case 'figma_update_node': {
      const nodeId = String(args.nodeId || '').trim();
      if (!nodeId) throw new Error('缺少必需参数 nodeId');
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node) throw new Error(`未找到节点: ${nodeId}`);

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
  if (msg.type === 'ui-resize') {
    if (msg.mini) {
      figma.ui.resize(MINI_SIZE.width, MINI_SIZE.height);
      if (msg.dock) dockToSide(msg.dock);
    } else {
      figma.ui.resize(FULL_SIZE.width, FULL_SIZE.height);
    }
    return;
  }
  if (msg.type !== 'mcp-command') return;
  try {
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
