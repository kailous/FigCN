import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('../docs/',import.meta.url)))
const site='https://figcn.rainforest.org.cn/'
const words=JSON.parse(fs.readFileSync('enhance-rules.json')).plugin_search.keywords
const privacy='只读保护能阻止写入，但外部模型仍可能收到读取的内容。请先用不含客户资料的测试文件。FigCN 不限 MCP 调用次数，外部客户端和模型可能收费。'
const guides=[
['chinese-plugin-search','中文搜插件','Figma 插件不知道英文名，怎么用中文搜？','在 Figma 的「工具」面板输入「斜切」查找 Skew，或输入「抠图」查找去背景工具。已收录的插件会显示中文名和卡片简介。','用中文找插件',[
'使用 FigCN 4.1.4 或更高版本，在「设置 → 效率增强」确认已开启「中文搜插件」，再启动服务。',
'打开设计文件，在「工具」面板搜索「斜切」。看到「斜切 · Skew」后，悬停查看中文简介。插件内部界面保持原样。',
'如果只知道用途，试试下表中的通用关键词。搜索结果由 Figma 提供。'],
'找不到插件怎么办？','先试试英文原名。若清单中没有这个插件，可提交 Figma Community 详情页链接。审核发布后，FigCN 在启动时和运行期间每 15 分钟检查词典更新。网络异常时继续使用缓存。',
'<figure><a href="images/guide/chinese-plugin-search.webp"><img src="images/guide/chinese-plugin-search.webp" alt="Figma 工具面板显示插件双语名称与悬停中文简介" loading="lazy"></a><figcaption>已收录插件自动显示中英双语名称与悬停中文简介（点击放大）</figcaption></figure><p><a href="plugins.html">查看中文插件清单或提交链接 →</a></p><table><caption>通用关键词与英文搜索词</caption>'+['抠图','手机样机','样机','弥散渐变','图标'].map(k=>'<tr><th>'+k+'</th><td lang="en">'+words[k]+'</td></tr>').join('')+'</table>',1,'images/guide/chinese-plugin-search.webp'],
['plugin-sidebar','常用插件','如何把常用 Figma 插件固定在画布旁？','打开 FigCN 的「常用插件侧边栏」，进入 Figma 文件，在「工具」面板点插件旁的图钉。以后点画布旁的图标就能启动它。','按工作顺序整理插件',[
'先选三个反复使用的工具。做电商图时，可以依次放去背景、样机和图标插件。',
'已用过的插件也可以点侧边栏的「＋」查找并固定。遇到多命令插件，点开后再选具体命令。',
'右键图标调整顺序或移除。重新打开文件，确认常用工具仍在。若整栏不见了，先检查 FigCN 的独立开关。'],
'固定以后插件一直在运行吗？','固定的是启动入口。普通插件点关闭就会退出。FigCN Bridge 收起后仍可保持连接，需要断开时右键选择「停止 FigCN Bridge」。',
'<figure><a href="images/guide/plugin-sidebar-pin.webp"><img src="images/guide/plugin-sidebar-pin.webp" alt="Figma 画布右侧常用插件栏与加号固定面板" loading="lazy"></a><figcaption>点侧边栏「＋」搜索并一键固定常用插件到画布旁</figcaption></figure><figure><a href="images/guide/bridge-keep-alive.webp"><img src="images/guide/bridge-keep-alive.webp" alt="FigCN Bridge 收起后台保活绿点与只读保护开关" loading="lazy"></a><figcaption>FigCN Bridge 收起后仍保持绿点在线，普通插件点关闭即退出</figcaption></figure>',0,'images/guide/plugin-sidebar-pin.webp'],
['mcp','本地连接','怎么用 FigCN 给 Figma 接入本地 MCP？','启动本机 MCP 服务，在 Figma 运行 Bridge，再把 FigCN 的接入提示词发给 AI 助手。首次连接时，先用只读模式验证选区。','从空文件开始验证',[
'在 FigCN 开启 MCP，复制 Bridge 的 manifest.json 路径。首次使用时，在 Figma 桌面端的「插件 → 开发」中从清单导入。',
'在测试文件中运行 FigCN Bridge，开启只读保护。将「设置 → AI MCP」中的接入提示词发给助手，请它调用 figma_get_status，核对文件名和页面。',
'在画布选中一张卡片，让助手调用 figma_get_selection。换选另一个图层，核对返回的节点 ID 是否改变。'],
'有工具列表却读不到图层？','检查目标文件中的 Bridge 是否运行。多文件连接时先选择目标，再读取选区。若版本不匹配，点击「更新插件」，重开 Bridge 并刷新工具列表。提示词更新只影响下次复制的内容。',
'<aside><a href="mcp.html">浏览 67 个 MCP 工具与可复制指令 →</a><br>使用豆包时，在「设置 → AI MCP → 快速接入 AI 客户端」选择「豆包」，复制<a href="help.html#doubao">专用提示词</a>，粘贴到本地工作模式即可验证。其他助手可使用通用提示词或手动配置。默认 Streamable HTTP 地址<code>http://127.0.0.1:18456/mcp</code>仅支持 SSE 时使用<code>http://127.0.0.1:18456/sse</code>Bridge 使用固定端口 18456。曾修改端口的用户请将应用与 AI 客户端同步到该端口。</aside><figure><a href="images/guide/mcp-import-bridge.webp"><img src="images/guide/mcp-import-bridge.webp" alt="在 Figma 桌面端导入 FigCN Bridge manifest.json 清单" loading="lazy"></a><figcaption>首次使用：在 Figma「插件 → 开发」导入 ~/.figcn/plugin-bridge/manifest.json</figcaption></figure><figure><a href="images/guide/mcp-client-tools.webp"><img src="images/guide/mcp-client-tools.webp" alt="AI 客户端成功接入 FigCN 本地 MCP （旧版截图）" loading="lazy"></a><figcaption>图中为旧版。FigCN 4.2.7 与 Bridge 1.1.1 提供 67 个工具。升级 FigCN 后，在「设置 → AI MCP」点击「更新插件」，重新运行 Bridge 并刷新客户端工具列表。</figcaption></figure>',3,'images/guide/mcp-client-tools.webp'],
['deepseek','DeepSeek Harness','如何用 DeepSeek Harness 核对 Figma 配色？','使用支持本地 MCP 的 DeepSeek Harness，连接 FigCN 后，可以直接核对选中图层的填充色。这个流程需要能调用工具的客户端，单独打开聊天网页无法完成。','用两个色块验证读取范围',[
'先按 <a href="figma-mcp.html">MCP 接入指南</a> 启动 Bridge。把 FigCN 接入提示词发给 DeepSeek Harness，或手动添加本地 MCP 地址。保持只读。',
'新建两个纯色矩形，分别设置为 #2563EB 和 #16A34A。只选蓝色矩形，发送下面的指令。',
'对照属性面板检查返回的色值。改选绿色矩形后重复提问。若仍返回蓝色，要求重新读取当前选区，并检查打开 Bridge 的文件。'],
'为什么实际设计稿里的颜色不一样？','先区分图层填充色和屏幕上的合成颜色。透明度、渐变、叠加图层都能改变视觉效果。让助手列出原始填充和透明度，缺失字段留空。',
'<blockquote>请重新读取 Figma 当前选区。只列选中节点的名称、ID、纯色填充的十六进制值和透明度。没有读到的字段写「未知」，不要修改画布。</blockquote><figure><a href="images/guide/deepseek-color-check.webp"><img src="images/guide/deepseek-color-check.webp" alt="DeepSeek Harness 在只读模式下读取 Figma 蓝绿矩形选区色值 #2563EB 与 #16A34A 示意图" loading="lazy"></a><figcaption>先选蓝色矩形 #2563EB 核对返回 ID 与色值，再换选绿色矩形 #16A34A 二次验证读取范围</figcaption></figure>',4,'images/guide/deepseek-color-check.webp'],
['ai-edit-text','批量改稿','Figma 如何用 AI 批量修改按钮文案？','通过 FigCN Bridge 先读取选中文字层，再按节点 ID 提交新文案。用选区限定范围，可以避免把其他页面同名按钮一起改掉。','三个按钮，只改两个',[
'完成 <a href="figma-mcp.html">本地 MCP 连接</a>，复制测试画板。创建「确定」「取消」「确定」三个文字层，第三个放到另一个弹窗中。',
'只选前两个文字层，开启只读保护，让助手列出 ID、旧文案和新文案。若返回容器，请重新选择文字层。',
'核对两行清单后再关闭只读。让助手复核选区与原文，仅对确认的 ID 调用 figma_batch_set_text。完成后恢复只读，检查第三个按钮和窄屏换行。'],
'如何判断改稿成功？','前两个按钮应变为「保存修改」「放弃修改」，第三个仍为「确定」。逐个检查字号、截断和组件实例。发现误改请立即撤销并核对清单。',
'<blockquote>用 figma_get_selection 读取选区。把「确定」拟改为「保存修改」，把「取消」拟改为「放弃修改」。先给对照表，不要写入。选中内容不是两个文字层就停止。</blockquote><figure><a href="images/guide/ai-edit-text-flow.webp"><img src="images/guide/ai-edit-text-flow.webp" alt="Figma AI 批量修改按钮文案：三个按钮只改选中的前两个，先只读对照再调用 figma_batch_set_text" loading="lazy"></a><figcaption>三个按钮只选前两个：先只读核对 ID 对照表，再用 figma_batch_set_text 精准替换，第三个「确定」零误改</figcaption></figure><figure><a href="images/guide/bridge-keep-alive.webp"><img src="images/guide/bridge-keep-alive.webp" alt="FigCN Bridge 面板中的只读保护开关" loading="lazy"></a><figcaption>核对对照表阶段保持「只读保护」开启，写入完成后立刻恢复只读</figcaption></figure>',2,'images/guide/ai-edit-text-flow.webp'],
['upstream-proxy','上游代理','FigCN 和 Clash、Surge 怎么一起用？','保持原代理工具运行，启动 FigCN 4.2.7。「智能网络适配」会检测当前本机代理并验证能否连接 Figma。旧版可开启「串联本地代理工具」。','让 FigCN 跟随系统代理',[
'打开 FigCN，查看面板上的网络状态。新版默认自动适配，旧版需开启串联并等待自动侦测。',
'开启汉化服务，完全退出 Figma 再打开。FigCN 会在系统代理变化后验证新线路。一分钟内两次自动恢复后，请保持 FigCN 为系统代理，其他工具若弹出接管提示请选择取消。第三次冲突或验证失败时暂停接管。选择「恢复汉化」重试，或「保持当前网络」停止本次提醒。',
'需要固定端口时，先停止汉化，在设置中选择「手动指定」。例如工具的 HTTP 端口为 7890，可填 http://127.0.0.1:7890。请勿填写 FigCN 自己的监听端口。'],
'只有 TUN 模式，也需要填端口吗？','不需要。未启用系统代理时，FigCN 沿用系统网络。切换网络或唤醒后会自动复检，也可以在连接失败时点击「重新检查网络」。旧版可关闭串联。智能加速可能为部分域名选择直连。出现重复弹窗可看<a href="/post/22">社区排查图解</a>。',
'<figure><img src="upstream-route.png" alt="走上游时，Figma 请求先经过 FigCN，再交给原有代理工具"></figure><figure><a href="images/guide/mg-upstream-toggle.webp"><img src="images/guide/mg-upstream-toggle.webp" alt="什么情况开启或关闭使用上游代理对照图" loading="lazy"></a><figcaption>一张图分清何时开启上游代理、何时保持关闭</figcaption></figure><figure><a href="images/guide/mg-upstream-pitfalls.webp"><img src="images/guide/mg-upstream-pitfalls.webp" alt="上游代理 4 条必看防踩坑注意事项" loading="lazy"></a><figcaption>配置一次长期稳用：4 条避坑检查清单</figcaption></figure>',2,'upstream-route.png']
]
const file=i=>'figma-'+guides[i][0]+'.html'
const link=i=>'<a href="'+file(i)+'">'+guides[i][2]+'</a>'
function page(name,title,desc,body,image='figma-figcn.png'){
const url=site+name
const schema={'@context':'https://schema.org','@type':name==='guides.html'?'CollectionPage':'TechArticle',headline:title,description:desc,url,inLanguage:'zh-CN',image:site+image,author:{'@type':'Organization',name:'FigCN',url:site}}
if (name === 'figma-mcp.html') schema.dateModified='2027-01-02'
else if (name === 'figma-upstream-proxy.html') schema.dateModified='2027-01-02'
else if (name === 'figma-deepseek.html') schema.dateModified='2026-12-30'
fs.writeFileSync(name,`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | FigCN</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${url}"><link rel="icon" href="icon.svg">
<meta property="og:title" content="${title}"><meta property="og:description" content="${desc}">
<meta property="og:url" content="${url}"><meta property="og:image" content="${site+image}">
<script type="application/ld+json">${JSON.stringify(schema)}</script>
<link rel="stylesheet" href="guides.css"><script defer src="guide-track.js"></script><script defer src="lightbox.js?v=1"></script></head>
<body><nav><a href="./"><img src="icon.svg" width="32" alt="">FigCN</a><a href="guides.html">功能指南</a><a href="community.html">社区</a><a href="./#macDownloadBtn">下载</a></nav>
<main><h1>${title}</h1><p class="intro">${desc}</p>
${body}
</main><footer><a href="help.html">安装与排错</a><a href="changelog.html">更新记录</a><a href="https://github.com/kailous/FigCN">GitHub ↗</a></footer></body></html>\n`)
}
page('guides.html','FigCN 功能指南','从中文搜插件到让 AI 校对画布，选一个手头的任务开始。',guides.map((g,i)=>`<div class="row"><small>0${i+1}　${g[1]}</small>${link(i)}</div>`).join('\n')+'<h2>更多使用技巧</h2><p><a href="plugins.html">插件清单与提交</a>　<a href="figma-chinese-fonts.html">中文字体与收藏</a>　<a href="figma-slow-fix.html">加载加速</a>　<a href="figma-version-outdated.html">版本提示</a></p>')
guides.forEach(([slug,label,title,desc,task,steps,q,a,demo,next,ogImg],i)=>page(file(i),title,desc,`${demo}
<h2>${task}</h2><ol>${steps.map(s=>'<li>'+s+'</li>').join('\n')}</ol>
<h2>${q}</h2><p>${a}</p>
${i>=2&&i<=4?'<aside>'+privacy+'</aside>':''}
<div class="row"><small>继续阅读</small>${link(next)}</div>
<a href="community.html">到社区提问 ↗</a>`,ogImg))
for(const f of ['llms.txt','llms-full.txt']){
const old=fs.readFileSync(f,'utf8').split('\n## FigCN 功能指南\n')[0].trimEnd()
fs.writeFileSync(f,old+'\n\n## FigCN 功能指南\n\n'+guides.map((g,i)=>'- ['+g[2]+']('+site+file(i)+') '+g[3]).join('\n')+'\n')
}
