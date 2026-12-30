"""Sign an independent FigCN prompt release using the existing MCP key."""
import argparse, datetime, hashlib, json, os, subprocess, tempfile
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('version')
parser.add_argument('--min-app', default='4.2.3')
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
folder = root / 'docs/prompts'
text = (folder / 'ai-setup.md').read_text(encoding='utf8')
for version in [args.version, args.min_app]:
    if len(version.split('.')) != 3 or not all(x.isascii() and x.isdigit() for x in version.split('.')):
        parser.error('Expected major.minor.patch')
if not all('{{'+k+'}}' in text for k in ['port','svg','png']):
    parser.error('Missing placeholder')
payload = json.dumps(dict(kind='figcn-prompt-v1', version=args.version, minAppVersion=args.min_app,
                          updatedAt=datetime.date.today().isoformat(), template=text,
                          sha256=hashlib.sha256(text.encode()).hexdigest()), ensure_ascii=False)
openssl = os.getenv('OPENSSL', 'openssl')
key = Path(os.getenv('FIGCN_MCP_KEY', Path.home()/'.figcn-signing/mcp.pem'))
pub = subprocess.check_output([openssl,'pkey','-in',key,'-pubout','-outform','DER'])
if pub[-32:] != (root/'core/src/mcp-public.bin').read_bytes():
    raise ValueError('Wrong signing key')
with tempfile.TemporaryDirectory() as tmp:
    src = Path(tmp)/'payload'
    src.write_bytes(payload.encode())
    sig = subprocess.check_output([openssl,'pkeyutl','-sign','-rawin','-inkey',key,'-in',src])
data = json.dumps(dict(payload=payload, signature=list(sig)),ensure_ascii=False).encode()
if len(data) > 131072:
    parser.error('Manifest too large')
(folder/'manifest.json').write_bytes(data)
