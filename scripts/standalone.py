"""Build a second, self-contained MV3 target without changing the helper edition."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import tarfile
from urllib.request import urlopen
from zipfile import ZipFile

root = Path(__file__).resolve().parents[1]
cache = root / '.cache/wasm'
cache.mkdir(parents=True, exist_ok=True)
(root / 'dist').mkdir(exist_ok=True)
stage = tempfile.TemporaryDirectory(dir=root / 'dist')
out = Path(stage.name)
version = '314.0.8'


def asset(url, digest):
    path = cache / url.split('/')[-1]
    if not path.exists():
        with urlopen(url, timeout=120) as response:
            path.write_bytes(response.read())
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected checksum for {path.name}')
    return path


with ZipFile(root / 'public/shutterwinn-extension.zip') as source:
    for name in source.namelist():
        if name.endswith('/'):
            continue
        target = out / name.split('/', 1)[1]
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(source.read(name))
manifest = json.loads((out / 'manifest.json').read_text())
manifest.update(name='ShutterWinn Standalone (Experimental)', short_name='SW Offline',
                content_security_policy={'extension_pages': "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; connect-src 'self' https://*.googleusercontent.com https://photos.fife.usercontent.google.com https://lh3.google.com"})
manifest['action']['default_title'] = manifest['name']
manifest['description'] = 'Experimental extension-only build. Scans are slower than in the Python edition.'
popup = out / 'popup.html'
popup.write_text(popup.read_text().replace(
    '<main>', '<main>\n    <p><strong>Experimental</strong> · Scans are slower than in the Python edition.</p>'
))
del manifest['key'], manifest['externally_connectable']
manifest['host_permissions'].remove('http://127.0.0.1/*')
manifest['permissions'].remove('webRequest')
(out / 'manifest.json').write_text(json.dumps(manifest, indent=2))
(out / 'background.js').write_text('importScripts("photos-api.js","cull.js");\n')
html = out / 'review/index.html'
html.write_text('\n'.join(line for line in html.read_text().splitlines() if 'fonts.g' not in line))
runtime = out / 'engine'
runtime.mkdir(exist_ok=True)
archive = asset(f'https://registry.npmjs.org/pyodide/-/pyodide-{version}.tgz',
                '9a52704e0ae5b07aaacb8e4fed9f1658e8024694a078695ea45ac79dee4cefcb')
with tarfile.open(archive) as tar:
    for name in ('pyodide.mjs','pyodide.asm.mjs','pyodide.asm.wasm','python_stdlib.zip','pyodide-lock.json'):
        (runtime / name).write_bytes(tar.extractfile('package/' + name).read())
packages = json.loads((runtime / 'pyodide-lock.json').read_text())['packages']
for name in ['pillow','numpy','scipy','opencv-python']:
    package = packages[name]
    wheel = asset(f"https://cdn.jsdelivr.net/pyodide/v{version}/full/{package['file_name']}", package['sha256'])
    shutil.copy(wheel, runtime)
for name in ['cull.py','cull_cloud.py','keeper_rank.py','cull_edge_review.py']:
    shutil.copy(root / 'culling' / name, runtime)
subprocess.run([root / 'node_modules/.bin/wat2wasm', root / 'standalone/sift.wat',
                '-o', runtime / 'sift.wasm'], check=True)
for name in ['scan.py','worker.mjs','imagehash.py','sift.mjs']:
    shutil.copy(root / 'standalone' / name, runtime)
shutil.make_archive(str(root / 'dist/standalone'), 'zip', out)
archive = root / 'dist/standalone.zip'
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix('.zip.sha256').write_text(f'{digest}  standalone.zip\n')
print(archive, digest)
stage.cleanup()
