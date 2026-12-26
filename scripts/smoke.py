"""Exercise the local server in a disposable checkout without user credentials."""
import os
import json
import shutil
import socket
import subprocess
import tempfile
import time
from http.client import HTTPConnection
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
origin = "http://127.0.0.1:38765"


def request(port, path, status=200, body=None, source=origin, media=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        headers = {"Origin": source, "Content-Type": "application/json"}
        if media:
            headers.update({"ShutterWinn-Media": json.dumps(media), "Content-Type": "image/jpeg"})
        conn.request("GET" if body is None else "POST", path,
                     body if media or body is None else json.dumps(body), headers)
        response = conn.getresponse()
        data = response.read()
        assert response.status == status, (path, response.status, data[:120])
        if response.getheader("Content-Type", "").startswith("application/json"):
            return json.loads(data)
        return data
    finally:
        conn.close()


with socket.socket() as sock:
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 38765))

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for name in ["code", "culling"]:
        (root / name).mkdir()
        for file in (ROOT / name).glob("*.py"):
            shutil.copy(file, root / name)
        if (ROOT / name / ".venv/bin/python").is_file():
            (root / name / ".venv").symlink_to(ROOT / name / ".venv")
        shutil.copy(ROOT / name / ("requirements.txt" if name == "culling" else "requirements-picker.txt"), root / name)
    (root / "build-culling").symlink_to(ROOT / "build-culling")
    for archive in (ROOT / "build-culling").glob("*.zip"):
        with ZipFile(archive) as package:
            assert package.testzip() is None
            assert not any("credentials" in x or "token.json" in x for x in package.namelist())
    photos = root / "photos"
    photos.mkdir()
    for name in ("a.jpg", "b.jpg"):
        shutil.copy(ROOT / "src/lake.jpg", photos / name)
    shutil.copy(ROOT / "start.sh", root)
    proc = subprocess.Popen(["bash", "start.sh"], cwd=root, env={**os.environ, "SHUTTERWINN_OPEN":"0", "PORT":"38765", "SHUTTERWINN_PICKER_HELPER":str(root / "code")})
    try:
        for _ in range(900):
            assert proc.poll() is None, "Services stopped unexpectedly"
            try:
                request(38765, "/api/cull/batches")
                break
            except ConnectionRefusedError:
                time.sleep(.2)
        assert b"/review/assets/" in request(38765, "/review/")
        request(38765, "/api/cull/library", 400, {"scope": "full"})
        request(38765, "/api/cull/library", 400,
                {"scope": "range", "from": "2025-02-29", "to": "2025-03-01"})
        cloud = request(38765, "/api/cull/library", 201,
                        {"scope": "select", "limit": 1, "similarity": "near-identical"})
        api = f"/api/cull/{cloud['id']}/library-"
        image = (photos / "a.jpg").read_bytes()
        item = {"account": "a" * 64, "mediaKey": "selected", "dedupKey": "original", "name": "a.jpg"}
        request(38765, api + "original", 400, image, media=item)
        request(38765, api + "selection", 400, {"keys": ["selected", "other"]})
        request(38765, api + "selection", 200, {"keys": ["selected"]})
        request(38765, api + "original", 400, image, media={**item, "mediaKey": "other"})
        assert request(38765, api + "original", 200, image, media=item)["done"] == 1
        request(38765, api + "finish", 202, {"cancel": True})
        request(38765, api + "original", 400, image, media=item)
        if (root / "code/.venv/bin/python").is_file():
            error = request(38765, "/api/cull/library-picker", 400, {})
            assert "credentials.json" in error["error"], error
        request(38765, "/api/cull/batches", 403, {}, "https://example.org")
        batch = request(38765, "/api/cull/batches", 201, {
            "type": "local", "folder": str(photos), "similarity": "near-identical",
            "recursive": True, "aiReview": False,
        })
        for _ in range(150):
            result = request(38765, "/api/cull/" + batch["id"])
            if result["status"] in ("ready", "error", "failed"):
                break
            time.sleep(.2)
        assert result["status"] == "ready", result
        assert result["manifest"]["fileCount"] == 2
        assert any(group["type"] == "Exact byte matches" for group in result["manifest"]["groups"])
        subprocess.run([root / "culling/.venv/bin/python", ROOT / "scripts/test_keeper_rank.py"], check=True)
        print("Local duplicate scan and service checks passed")
    finally:
        proc.terminate()
        proc.wait(timeout=10)
