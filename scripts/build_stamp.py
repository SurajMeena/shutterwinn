"""Detect stale source builds without requiring Node for packaged releases."""
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "build-culling"
STAMP = UI / ".source-digest"


def digest():
    inputs = ["index.html", "package.json", "package-lock.json", "vite.config.mjs",
              "pack-extension.sh", "scripts/bundle.py", "scripts/build_stamp.py"]
    for folder in ("src", "public", "shutterwinn-extension"):
        paths = (ROOT / folder).rglob("*") if folder == "src" else (ROOT / folder).iterdir()
        inputs.extend(str(path.relative_to(ROOT)) for path in paths
                      if path.is_file() and path.suffix in {
                          ".js", ".jsx", ".css", ".html", ".json", ".png", ".jpg", ".svg", ".ico", ".txt"
                      })
    checksum = sha256()
    for name in sorted(inputs):
        checksum.update(name.encode() + b"\0")
        checksum.update(sha256((ROOT / name).read_bytes()).digest())
    return checksum.hexdigest()


if __name__ == "__main__":
    current = (STAMP.is_file() and STAMP.read_text() == digest()
               and (UI / "shutterwinn-extension.zip").is_file()
               and (ROOT / "shutterwinn-extension/review/index.html").is_file())
    raise SystemExit(0 if current else 1)
