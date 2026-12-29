"""Serve the ShutterWinn interface and its private local API."""
import json
import mimetypes
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
from datetime import datetime
from urllib.parse import parse_qs, unquote, urlparse

import cull
import cull_picker_bridge
import cull_presets
import cull_trash
import cull_cloud

PORT = int(os.environ.get("PORT", 8766))
ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "build-culling"
CLASSIC = ROOT / "classic"
LOCAL_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
EXTENSION = "chrome-extension://ijgfobnnkhaahagakelhcipaoaahgcho"
LOCAL_ORIGINS = {f"http://{host}" for host in LOCAL_HOSTS} | {EXTENSION}


def is_wsl():
    return sys.platform == "linux" and (
        bool(os.getenv("WSL_DISTRO_NAME") or os.getenv("WSL_INTEROP"))
        or "microsoft" in os.uname().release.lower()
    )


def local_path(value):
    """Translate Windows drive paths using the distribution's actual mount settings."""
    if not isinstance(value, str) or not is_wsl():
        return value
    value = value.strip('"')
    if len(value) < 3 or value[1:3] not in (":\\", ":/"):
        return value
    result = subprocess.run(["wslpath", "-u", value], capture_output=True, text=True)
    path = result.stdout.rstrip("\r\n")
    if result.returncode or not path.startswith("/"):
        raise ValueError("Enter a WSL folder path such as /mnt/c/Users/you/Pictures.")
    return path


def pick_folder(prompt):
    title = str(prompt)[:120]
    if sys.platform == "darwin":
        script = """on run argv
          try
            tell application (path to frontmost application as text)
              return POSIX path of (choose folder with prompt (item 1 of argv))
            end tell
          on error number -128
            return ""
          end try
        end run"""
        command = ["osascript", "-e", script, "--", title]
    elif is_wsl():
        # Keep all user input out of the PowerShell program.
        script = """
        $ErrorActionPreference = 'Stop'
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        Add-Type -AssemblyName System.Windows.Forms
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $dialog.Description = 'Choose a folder for ShutterWinn'
        $dialog.ShowNewFolderButton = $false
        $owner = New-Object System.Windows.Forms.Form
        $owner.TopMost = $true
        try {
            if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
                [Console]::WriteLine($dialog.SelectedPath)
            }
        } finally {
            $dialog.Dispose()
            $owner.Dispose()
        }
        """
        executable = shutil.which("powershell.exe") or "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
        command = [executable, "-NoProfile", "-NonInteractive", "-STA", "-Command", script]
    elif (os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY")) and shutil.which("zenity"):
        command = ["zenity", "--file-selection", "--directory", "--title", title]
    elif (os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY")) and shutil.which("kdialog"):
        command = ["kdialog", "--title", title, "--getexistingdirectory"]
    else:
        raise ValueError("No desktop folder picker available. Paste your folder path in the field.")
    hint = ("Could not open the Windows picker. Paste a path such as /mnt/c/Users/you/Pictures."
            if is_wsl() else "Could not open the folder picker. Paste the folder path instead.")
    try:
        result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError as exc:
        raise ValueError(hint) from exc
    if result.returncode == 1 and command[0] in ("zenity", "kdialog") and not result.stderr.strip():
        return None
    if result.returncode:
        raise ValueError(hint)
    path = result.stdout.rstrip("\r\n")
    if not path:
        return None
    path = local_path(path)
    if not Path(path).is_absolute() or not Path(path).is_dir():
        raise ValueError("This folder is unavailable. Choose a mounted folder or enter its path.")
    return str(Path(path))


class Handler(BaseHTTPRequestHandler):
    def do_OPTIONS(self):
        if (self.headers.get("Host") not in LOCAL_HOSTS or
                self.headers.get("Origin") != EXTENSION or not self.path.startswith("/api/")):
            return self.send_error(403)
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, ShutterWinn-Media, ShutterWinn-AI-Key")
        self.end_headers()

    def end_headers(self):
        if self.headers.get("Origin") == EXTENSION and self.path.startswith("/api/"):
            self.send_header("Access-Control-Allow-Origin", EXTENSION)
            self.send_header("Vary", "Origin")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()

    def log_message(self, *_):
        pass

    def send_json(self, value, status=200):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_asset(self, root, relative):
        asset = (root / unquote(relative)).resolve()
        if not asset.is_relative_to(root) or not asset.is_file():
            return self.send_error(404)
        with asset.open("rb") as stream:
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(asset)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(asset.stat().st_size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                shutil.copyfileobj(stream, self.wfile)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        if self.headers.get("Host") not in LOCAL_HOSTS:
            return self.send_json({"error": "Invalid host."}, 403)
        url = urlparse(self.path)
        built = (UI / "index.html").is_file()
        if url.path in {"/", "/review", "/cull.html"} or url.path == "/review/" and not built:
            location = "/review/" if built else "/classic/cull.html"
            self.send_response(302)
            self.send_header("Location", location + (f"?{url.query}" if url.query else ""))
            self.end_headers()
            return
        if url.path.startswith("/review/"):
            return self.send_asset(UI.resolve(), url.path.removeprefix("/review/") or "index.html")
        if url.path == "/classic/cull-api.js":
            return self.send_asset(ROOT / "src", "cullApi.js")
        if url.path.startswith("/classic/"):
            return self.send_asset(CLASSIC, url.path.removeprefix("/classic/"))
        if url.path.startswith("/api/cull/"):
            return self.get_cull(url)
        return self.send_error(404)

    def do_POST(self):
        if self.headers.get("Host") not in LOCAL_HOSTS or self.headers.get("Origin") not in LOCAL_ORIGINS:
            return self.send_json({"error": "Only the local review page can modify a batch."}, 403)
        path = urlparse(self.path).path
        try:
            length = int(self.headers.get("Content-Length", "0"))
            prefix, _, action = path.rpartition("/")
            if action == "library-original" and prefix.startswith("/api/cull/"):
                if not 0 < length <= cull_cloud.MAX_FULL_SIZE_IMAGE:
                    return self.send_json({"error": "Expected a Google Photos image of up to 100 MB."}, 413)
                batch = cull.location(prefix.removeprefix("/api/cull/"))
                metadata = json.loads(unquote(self.headers.get("ShutterWinn-Media", "")))
                if not isinstance(metadata, dict):
                    raise ValueError("Expected Google Photos media metadata.")
                return self.send_json(cull_cloud.receive_original(batch, metadata, self.rfile, length))
            if not 0 <= length <= 2 * 1024 * 1024:
                return self.send_json({"error": "Request is too large."}, 413)
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("Expected a JSON object.")
            if path.startswith("/api/cull/"):
                if action in {"batches", "library", "library-picker", "picker", "similarity-preview"}:
                    body.pop("aiKey", None)
                    if "ShutterWinn-AI-Key" in self.headers:
                        body["aiKey"] = self.headers["ShutterWinn-AI-Key"]
                return self.post_cull(path, body)
            if path == "/api/pick":
                return self.send_json({"path": pick_folder(body.get("prompt") or "Choose a folder of photos")})
        except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as exc:
            return self.send_json({"error": str(exc)}, 400)
        return self.send_error(404)

    def get_cull(self, url):
        parts = url.path.split("/")[3:]
        try:
            if parts == ["similarity-settings"]:
                config = cull_presets.settings()
                return self.send_json({"preset": config["preset"], "aiReview": config.get("aiReview", False)})
            if parts == ["batches"]:
                rows = []
                for batch in cull.BATCHES.glob("*"):
                    if not cull.ID.fullmatch(batch.name):
                        continue
                    source_path = batch / "source.json"
                    source = cull.read(source_path)
                    if not source:
                        continue
                    manifest = cull.read(batch / "manifest.json", {})
                    progress = cull.read(batch / "progress.json", {})
                    folder = source.get("folder")
                    scope = source.get("scope")
                    label = (Path(folder).name or folder) if folder else source.get("run") or (
                        "Google Photos" if (source.get("libraryPicker") or scope == "select") else
                        f"Google Photos · {source['year']}" if scope == "year" and source.get("year") else
                        f"Google Photos · {source['from']} – {source['to']}" if scope == "range" and source.get("from") else
                        "Google Photos library" if source.get("type") == "library" else "Google Photos Picker")
                    created = manifest.get("created") or datetime.fromtimestamp(source_path.stat().st_mtime).astimezone().isoformat()
                    rows.append({"id": batch.name, "label": label, "created": created,
                                 "count": len(manifest["units"]) if manifest else None,
                                 "status": "ready" if manifest else progress.get("status", "interrupted"),
                                 "rankOnly": source.get("rankOnly", False)})
                rows.sort(key=lambda row: datetime.fromisoformat(row["created"]).timestamp(), reverse=True)
                return self.send_json(rows)
            batch = cull.location(parts[0])
            if len(parts) == 1:
                return self.send_json({**cull.state(batch), "localTrashEnabled": cull_trash.enabled()})
            if parts[1:] == ["local-trash"]:
                return self.send_json(cull_trash.journal(batch))
            if parts[1:] == ["export"]:
                return self.send_json(cull.export(batch))
            if len(parts) != 3 or not cull.ID.fullmatch(parts[2]):
                return self.send_error(404)
            if parts[1] == "preview":
                data = (batch / "previews" / f"{parts[2]}.jpg").read_bytes()
            elif parts[1] == "detail":
                data = cull.native_detail(batch, parts[2])
            elif parts[1] == "crop":
                query = parse_qs(url.query)
                xy = tuple(float(query.get(axis, ["0.5"])[0]) for axis in ("x", "y"))
                if not all(0 <= value <= 1 for value in xy):
                    raise ValueError("Invalid crop coordinates.")
                data = cull.optional_native_crop(batch, parts[2], xy)
            else:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "private, no-store")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass
        except (ValueError, OSError, KeyError) as exc:
            return self.send_json({"error": str(exc)}, 400)

    def post_cull(self, path, body):
        parts = path.split("/")[3:]
        if parts == ["similarity-settings"]:
            config = cull_presets.save_settings(body)
            return self.send_json({"preset": config["preset"], "aiReview": config["aiReview"]})
        if parts == ["batches"]:
            if body.get("type") == "local" and is_wsl():
                body["folder"] = local_path(body.get("folder"))
                if body.get("files"):
                    body["files"] = [local_path(name) for name in body["files"]]
            return self.send_json(cull.create(body), 201)
        if parts == ["library"]:
            return self.send_json(cull_cloud.start(body), 201)
        if parts == ["library-picker"]:
            return self.send_json(cull_picker_bridge.start_library(body), 201)
        if parts == ["picker"]:
            return self.send_json(cull_picker_bridge.start(body), 201)
        if len(parts) != 2:
            return self.send_error(404)
        batch = cull.location(parts[0])
        if parts[1] == "library-selection":
            return self.send_json(cull_picker_bridge.confirm_library(batch, body))
        if parts[1] == "library-item":
            return self.send_json(cull_cloud.receive(batch, body))
        if parts[1] == "library-finish":
            return self.send_json(cull_cloud.finish(batch, body), 202)
        if parts[1] == "picker-import":
            return self.send_json(cull_picker_bridge.finish(batch), 202)
        if parts[1] == "match-faces":
            return self.send_json(cull.match_faces(batch, body))
        if parts[1] == "decisions":
            return self.send_json(cull.update(batch, body))
        grouping_actions = {"similarity-preview": cull_presets.preview, "apply-similarity": cull_presets.apply_preview,
                            "group-photos": cull_presets.manual_change}
        if parts[1] in grouping_actions:
            return self.send_json({**grouping_actions[parts[1]](batch, body), "localTrashEnabled": cull_trash.enabled()})
        if parts[1] == "agent-packet":
            data = cull.agent_packet(batch, body["frames"])
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return self.wfile.write(data)
        if parts[1] == "local-plan":
            return self.send_json(cull_trash.describe(batch, body["version"]))
        if parts[1] == "local-trash":
            return self.send_json(cull_trash.execute(batch, body))
        if parts[1] == "restore":
            return self.send_json(cull_trash.restore(batch, body.get("id"), body.get("folder")))
        if parts[1] == "cloud-plan":
            current = cull.state(batch)
            if body.get("version") != current.get("decisions", {}).get("version"):
                raise ValueError("Reload the batch before approving this review.")
            return self.send_json(cull_cloud.plan(current))
        if parts[1] == "cancel":
            with cull.LOCK:
                stop = cull.ACTIVE.get(batch.name)
                if stop:
                    stop.set()
            return self.send_json({"ok": True})
        if parts[1] == "resume":
            cull.launch(batch)
            return self.send_json({"ok": True})
        return self.send_error(404)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", PORT), Handler) as server:
        address = f"http://127.0.0.1:{PORT}/review/"
        print(f"ShutterWinn running at {address}", flush=True)
        if os.getenv("SHUTTERWINN_OPEN") == "1":
            import webbrowser
            from threading import Thread
            Thread(target=webbrowser.open, args=(address,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
