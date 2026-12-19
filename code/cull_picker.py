"""Use the local Google Photos account for ShutterWinn’s Picker."""
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack
import json
import os
from pathlib import Path
from queue import SimpleQueue
import re
import shutil
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import time
from urllib.parse import quote, urlsplit

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import AuthorizedSession
from google.oauth2.credentials import Credentials
from requests import RequestException

from picker_login import SCOPES, authenticate

BASE = "https://photospicker.googleapis.com/v1"
TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/heic": ".heic", "image/heif": ".heif"}


def call(http, method, path, *, timeout=20, **kwargs):
    response = http.request(method, BASE + path, timeout=timeout, **kwargs)
    if not response.ok:
        message = {
            401: "Google Photos authorization expired. Start a new Google Photos scan to sign in again.",
            403: "Google denied Picker access. Check that the Picker API is enabled for this account.",
            404: "The selection expired. Start a new Google Photos batch.",
        }.get(response.status_code, f"Google Photos Picker returned HTTP {response.status_code}.")
        raise ValueError(message)
    return response.json() if response.content else {}


def start(http, limit):
    session = call(http, "POST", "/sessions", json={"pickingConfig": {"maxItemCount": str(limit)}})
    url = urlsplit(session["pickerUri"])
    if url.scheme != "https" or url.netloc != "photos.google.com":
        raise ValueError("Google Photos returned an unexpected Picker link.")
    return {"id": session["id"], "url": session["pickerUri"]}


def polling_seconds(value, default):
    if isinstance(value, str) and re.fullmatch(r"\d+(?:\.\d+)?s", value):
        return float(value[:-1])
    return default


def wait_for_selection(http, endpoint, wait):
    session = call(http, "GET", endpoint)
    settings = session.get("pollingConfig") or {}
    deadline = time.monotonic() + polling_seconds(settings.get("timeoutIn"), 300)
    while not session.get("mediaItemsSet"):
        if not wait:
            return False
        settings = session.get("pollingConfig") or {}
        remaining = deadline - time.monotonic()
        interval = max(1, polling_seconds(settings.get("pollInterval"), 4))
        if remaining <= 0 or polling_seconds(settings.get("timeoutIn"), 300) == 0:
            raise ValueError("The wait for Google Photos timed out. Open Google Photos to resume the import.")
        time.sleep(min(interval, remaining))
        session = call(http, "GET", endpoint)
    return True


def download_workers(total):
    cores = getattr(os, "process_cpu_count", os.cpu_count)() or 1
    default = max(4, min(16, cores * 2))
    configured = os.environ.get("SHUTTERWINN_DOWNLOAD_WORKERS", "")
    return min(total, max(1, min(32, int(configured) if configured.isascii() and
                                configured.isdecimal() and len(configured) <= 2 else default)))


def import_progress(target, stage, **counts):
    with NamedTemporaryFile(mode="w", dir=target, delete=False) as temporary:
        path = Path(temporary.name)
        try:
            json.dump({"status": "importing", "stage": stage, **counts}, temporary)
            temporary.close()
            path.replace(target / "progress.json")
        finally:
            path.unlink(missing_ok=True)


def list_selection(http, session_id, limit):
    items = []
    seen = set()
    tokens = set()
    params = {"sessionId": session_id, "pageSize": 100}
    while True:
        page = call(http, "GET", "/mediaItems", params=params)
        for item in page.get("mediaItems", []):
            if item["id"] in seen:
                raise ValueError("Google returned a repeated photo in the selection.")
            seen.add(item["id"])
            items.append(item)
            if len(items) > limit:
                raise ValueError(f"Choose no more than {limit} items in the Picker.")
        token = page.get("nextPageToken")
        if not token:
            break
        if token in tokens:
            raise ValueError("Google returned a repeated page token.")
        tokens.add(token)
        params["pageToken"] = token
    return items


def fetch(http, target, session_id, limit, *, wait=False, download_session=None):
    endpoint = "/sessions/" + quote(session_id, safe="")
    if not wait_for_selection(http, endpoint, wait):
        return {"selected": False}
    import_progress(target, "listing")
    items = list_selection(http, session_id, limit)

    with TemporaryDirectory(prefix=".picker-", dir=target) as directory:
        selection = Path(directory) / "selection"
        selection.mkdir(mode=0o700)
        pending = selection / "photos"
        pending.mkdir(mode=0o700)
        downloads = []
        metadata = {}
        skipped = []
        videos = 0
        for item in items:
            media = item.get("mediaFile", {})
            mime = media.get("mimeType") or ""
            name = media.get("filename") or "Google Photos item"
            if item.get("type") == "VIDEO" or mime.startswith("video/"):
                videos += 1
                skipped.append({"name": name, "reason": "Video skipped"})
                continue
            suffix = TYPES.get(mime)
            if item.get("type") != "PHOTO" or not suffix:
                skipped.append({"name": name, "reason": "Unsupported Google Photos file type"})
                continue
            base = media.get("baseUrl", "")
            url = urlsplit(base)
            if url.scheme != "https" or not url.hostname or not url.hostname.endswith(".googleusercontent.com"):
                raise ValueError("Google Photos returned an unexpected download URL.")
            local = f"{len(metadata) + 1:05d}{suffix}"
            downloads.append((base + "=d", pending / local))
            metadata[local] = {"name": name, "pickerId": item["id"], "date": item.get("createTime") or "", "url": ""}
        if not metadata:
            if videos and videos == len(items):
                message = "The selected video was skipped." if videos == 1 else f"All {videos} selected videos were skipped."
                raise ValueError(message + " Start a new batch and select at least one photo.")
            raise ValueError("Start a new batch and select at least one JPEG, PNG, HEIC or HEIF photo.")
        total = len(downloads)
        workers = download_workers(total)
        sessions = SimpleQueue()

        def download(item):
            url, destination = item
            client = sessions.get()
            try:
                with client.get(url, stream=True, timeout=(10, 45)) as response:
                    if not response.ok:
                        raise ValueError(f"Google Photos could not download a selected photo (HTTP {response.status_code}).")
                    with destination.open("xb") as output:
                        for block in response.iter_content(128 * 1024):
                            output.write(block)
                if not destination.stat().st_size:
                    raise ValueError("Google Photos returned an empty image.")
            finally:
                sessions.put(client)

        import_progress(target, "download", done=0, total=total, skipped=len(skipped))
        with ExitStack() as stack:
            for _ in range(workers):
                sessions.put(stack.enter_context(download_session()) if download_session else http)
            pool = stack.enter_context(ThreadPoolExecutor(max_workers=workers))
            futures = [pool.submit(download, item) for item in downloads]
            last_update = 0.0
            try:
                for done, future in enumerate(as_completed(futures), 1):
                    future.result()
                    now = time.monotonic()
                    if done == total or now - last_update >= .2:
                        import_progress(target, "download", done=done, total=total, skipped=len(skipped))
                        last_update = now
            finally:
                for future in futures:
                    future.cancel()

        (selection / "import.json").write_text(json.dumps(metadata, ensure_ascii=True))
        (selection / "import-skipped.json").write_text(json.dumps(skipped, ensure_ascii=True))
        selection.rename(target / "picker-media")
    try:
        call(http, "DELETE", endpoint, timeout=3)
    except (ValueError, RequestException, RefreshError):
        pass  # The imported copies are already complete.
    return {"selected": True}


def main():
    data = json.load(sys.stdin)
    os.chdir(Path(__file__).resolve().parent)
    if not Path("credentials.json").is_file() and not Path("token.json").is_file():
        raise ValueError("Save a Desktop OAuth client as code/credentials.json. See How it works.")
    credentials = authenticate(allow_login=data["action"] == "start")
    with AuthorizedSession(credentials) as http:
        limit = data["limit"]
        if data["action"] == "start":
            return start(http, limit)
        session_id = data["session"]
        if not isinstance(session_id, str) or not re.fullmatch(r"[A-Za-z0-9_+=.~-]+", session_id):
            raise ValueError("Invalid Google Photos session.")
        if data["action"] == "selected":
            if not wait_for_selection(http, "/sessions/" + quote(session_id, safe=""), True):
                return {"count": 0}
            return {"count": len(list_selection(http, session_id, limit))}

        def download_session():
            # Create each worker's HTTP session using the token refreshed by the Picker calls.
            current = Credentials.from_authorized_user_info(json.loads(credentials.to_json()), SCOPES)
            return AuthorizedSession(current)

        return fetch(http, Path(data["folder"]), session_id, limit, wait=data.get("wait") is True,
                     download_session=download_session)


if __name__ == "__main__":
    try:
        result = main()
    except RefreshError:
        result = {"error": "Google Photos could not refresh its login. Start a new Google Photos scan to sign in again."}
    except RequestException:
        result = {"error": "Could not reach Google Photos. Check the connection and try again."}
    except (KeyError, OSError, TypeError):
        result = {"error": "Could not read the Google Photos import or its saved login."}
    except ValueError as exc:
        result = {"error": str(exc)}
    print(json.dumps(result))
