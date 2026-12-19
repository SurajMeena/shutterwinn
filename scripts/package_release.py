"""Package only the local runtime and built interface."""
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
files = [
    "README.md", "STANDALONE.md", "DEPLOY.md", "WORKFLOWS.md", "start.sh",
    "LICENSE", "THIRD_PARTY.md", "ShutterWinn.command", "code/picker_login.py", "code/cull_picker.py", "code/requirements-picker.txt",
    "classic/cull.css", "classic/cull.html", "classic/cull.js", "classic/tokens.css", "src/cullApi.js",
]
files += ["culling/" + name for name in (
    "cull.py", "cull_cloud.py", "cull_edge_review.py", "cull_embeddings.py",
    "cull_picker_bridge.py", "cull_presets.py", "cull_trash.py", "cull_trash.swift",
    "facet_worker.py", "keeper_rank.py", "server.py", "requirements.txt",
)]
files += ["extension_test/" + name for name in (
    "manifest.json", "background.js", "cull.js", "photos-api.js", "picker-capture.js",
    "popup.html", "popup.js", "popup.css", "logo.png",
)]
files += ["build-culling/" + name for name in (
    "index.html", "shutterwinn-extension.zip", "favicon.svg", "favicon.ico",
    "logo192.png", "logo512.png", "manifest.json", "robots.txt",
)]
files += [str(path.relative_to(root)) for path in sorted((root / "build-culling/assets").iterdir())
          if path.suffix in {".js", ".css", ".jpg"}]
files += [name.replace("build-culling/", "extension_test/review/", 1) for name in files
          if name.startswith("build-culling/") and not name.endswith((".zip", "robots.txt"))]
# Both public installation paths must ship the same server-backed extension.
with ZipFile(root / "build-culling/shutterwinn-extension.zip") as extension:
    expected = {name.replace("extension_test/", "shutterwinn-extension/", 1): root / name
                for name in files if name.startswith("extension_test/")}
    if sorted(entry.filename for entry in extension.infolist() if not entry.is_dir()) != sorted(expected):
        raise ValueError("Unexpected public extension contents")
    for member, source in expected.items():
        if extension.read(member) != source.read_bytes():
            raise ValueError(f"Extension copies differ for {member}")
    manifest = json.loads(extension.read("shutterwinn-extension/manifest.json"))
    if "http://127.0.0.1/*" not in manifest["host_permissions"] or manifest.get("short_name") == "SW Offline":
        raise ValueError("Public releases require the server-backed extension")

archive = root / "dist/shutterwinn.zip"
archive.parent.mkdir(exist_ok=True)
with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
    for name in files:
        path = root / name
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Invalid release input: {name}")
        bundle.write(path, "shutterwinn/" + name)
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n")
print(archive, digest)
