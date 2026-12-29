"""Generate the signed capability package. Never publish the private signing key."""
import json, os, re, subprocess, tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
bridge = root / 'mcp' / 'plugin-bridge'
code = (bridge / 'code.js').read_text()
ui = (bridge / 'ui.html').read_text()
version = re.search(r"const BRIDGE_VERSION = '(\d+\.\d+\.\d+)'", code)[1]
assert f"const UI_VERSION = '{version}'" in ui and f"FigCN Bridge {version}" in ui
tools = json.loads((bridge / 'tools.json').read_text())
assert sorted(t['name'] for t in tools) == sorted(re.findall(r"case '(figma_\w+)':", code))
assert all(t['name'] + ':' in ui for t in tools)
payload = json.dumps(dict(version=version, protocol=1, tools=tools, code=code,
                          ui=ui, manifest=(bridge / 'manifest.json').read_text()),
                     ensure_ascii=False, separators=(',', ':'))
openssl = os.getenv('OPENSSL', 'openssl')
key = Path(os.getenv('FIGCN_MCP_KEY', Path.home()/'.figcn-signing/mcp.pem'))
pub = subprocess.check_output([openssl,'pkey','-in',key,'-pubout','-outform','DER'])
if pub[-32:] != (root/'core/src/mcp-public.bin').read_bytes():
    raise ValueError('Wrong signing key')
def write_signed(name, content):
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp)/'payload'
        src.write_bytes(content.encode())
        sig = subprocess.check_output([openssl,'pkeyutl','-sign','-rawin','-inkey',key,'-in',src])
    out = root/'docs'/name
    envelope = json.dumps(dict(payload=content, signature=list(sig)),ensure_ascii=False)
    out.write_bytes((envelope+'\n').encode())
    print(version,len(tools),out)

write_signed('mcp-pack.json', payload)
write_signed('mcp-version.json', json.dumps(dict(version=version,protocol=1,count=len(tools))))

# Keep the public reference in sync, preserving curated Chinese examples.
from html import escape
tools = tools + json.loads((root/'core/src/file-tools.json').read_text())
page = root/'docs/mcp.html'
html = page.read_text()
start = html.index('<div id="catalog">') + len('<div id="catalog">')
end = html.index('</div>\n<p id="empty"',start)
rows = re.findall(r'<details .*?</details>',html[start:end])
by_name = {re.search(r'<code>(.*?)</code>',row)[1]:row for row in rows}
names = {tool['name'] for tool in tools}
rows = [row for name,row in by_name.items() if name in names]
for tool in tools:
    if tool['name'] not in by_name:
        name = escape(tool['name'])
        desc = escape(tool['description'])
        rows.append(f'<details data-group="画布"><summary><span>{name[6:]}</span><code>{name}</code><small>新工具</small></summary><div class="prompt"><p>请先解释 {name} 的用途和所需参数，暂不调用。{desc}</p><button class="copy">复制指令</button></div></details>')
html = html[:start] + '\n' + '\n'.join(rows) + '\n' + html[end:]
html = re.sub(r'\d+ 个( Figma)? 工具', lambda m: str(len(tools))+' 个'+(m[1] or '')+' 工具', html)
html = re.sub(r'\d+ 个工具', str(len(tools))+' 个工具',html)
html = re.sub(r'<span>FigCN MCP</span> / [^<]*',f'<span>FigCN MCP</span> / Bridge {version}',html)
page.write_text(html)
