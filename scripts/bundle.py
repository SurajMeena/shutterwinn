"""Build the unpacked extension and its download from one asset list."""
from pathlib import Path
from build_stamp import STAMP, digest
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZipFile

base = Path(__file__).resolve().parents[1]
ui = base / "build-culling"
plugin = base / "shutterwinn-extension"
download = base / "public/shutterwinn-extension.zip"
assets = ["manifest.json", "background.js", "cull.js", "photos-api.js", "picker-capture.js",
          "popup.html", "popup.css", "popup.js", "logo.png"]
for item in [*ui.iterdir(), *(ui / "assets").iterdir()]:
    if item.is_file() and item.suffix in {".js", ".css", ".jpg", ".html", ".svg", ".ico", ".png", ".json"}:
        name = Path("review") / item.relative_to(ui)
        (plugin / name).parent.mkdir(exist_ok=True, parents=True)
        copyfile(item, plugin / name)
        assets.append(name)
with ZipFile(download, "w", ZIP_DEFLATED) as archive:
    for name in assets:
        archive.write(plugin / name, Path("shutterwinn-extension") / name)
copyfile(download, ui / download.name)
STAMP.write_text(digest())
