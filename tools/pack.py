"""Zips the extension for the Chrome Web Store or for sharing. Run: python tools/pack.py"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / 'extension'
manifest = json.loads((EXT / 'manifest.json').read_text('utf8'))

named = {manifest['background']['service_worker'], manifest['action']['default_popup'],
         *manifest['icons'].values(), *manifest['action']['default_icon'].values(),
         *(f for group in manifest['content_scripts'] for f in group['js'])}
missing = [f for f in sorted(named) if not (EXT / f).is_file()]
if missing:
    raise SystemExit(f'manifest.json names files that do not exist: {missing}')

out = ROOT / 'dist' / f"trench-turbo-{manifest['version']}.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    files = {p.relative_to(EXT).as_posix(): p for p in EXT.rglob('*') if p.is_file()}
    files['LICENSE'] = ROOT / 'LICENSE'
    for name, path in sorted(files.items()):
        # A fixed date, so the same files always give the same zip.
        info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, path.read_bytes())
print(f'{out}  {out.stat().st_size / 1024:.0f} KB, {len(zipfile.ZipFile(out).namelist())} files')
