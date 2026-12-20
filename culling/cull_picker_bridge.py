"""Manage the Google Picker handoff from the local culling workspace."""
import json
import os
from pathlib import Path
import subprocess
import threading

import cull
import cull_cloud
from cull_presets import options

HELPER = Path(os.environ.get("SHUTTERWINN_PICKER_HELPER",
                             cull.ROOT / "code"))


def picker_call(action, **arguments):
    interpreter = HELPER / ".venv/bin/python"
    if not interpreter.is_file() or not (HELPER / "cull_picker.py").is_file():
        raise ValueError("Set up the ShutterWinn Google Photos helper before importing from Google Photos.")
    process = subprocess.run(
        [str(interpreter), "-B", str(HELPER / "cull_picker.py")],
        input=json.dumps({"action": action, "limit": cull.LIMIT, **arguments}),
        capture_output=True, text=True, timeout=600, umask=0o077,
    )
    if process.returncode:
        raise ValueError("The Google Photos helper could not start. Check the ShutterWinn setup.")
    result = json.loads(process.stdout)
    if "error" in result:
        raise ValueError(result["error"])
    return result


def start(body):
    model = body.get("aiModel", "")
    if not isinstance(model, str) or len(model) > 4096:
        raise ValueError("Choose a valid local model folder.")
    session = picker_call("start")
    batch = cull.create_batch({"type": "picker", "rankOnly": body.get("rankOnly") is True,
                               **options(body), "aiModel": model})
    cull.write(batch / "picker.json", session)
    cull.write(batch / "progress.json", {"status": "picking"})
    return {"id": batch.name, "url": session["url"]}


def start_library(body):
    session = picker_call("start")
    created = cull_cloud.start({**body, "limit": cull.LIMIT}, picker=True)
    batch = cull.location(created["id"])
    cull.write(batch / "picker.json", session)
    return {**created, "url": session["url"], "session": session["id"]}


def confirm_library(batch, body):
    keys = body.get("keys")
    if (not isinstance(keys, list) or not 1 <= len(keys) <= cull.LIMIT
            or not all(cull_cloud.valid_media_key(key) for key in keys)
            or len(set(keys)) != len(keys)):
        raise ValueError("Google Photos did not provide a valid selection of library IDs.")
    with cull.LOCK:
        session = cull.read(batch / "picker.json")
        source = cull.read(batch / "source.json")
        progress = cull.read(batch / "progress.json")
        if len(keys) > source.get("limit", cull.LIMIT):
            raise ValueError("The selection exceeds the batch limit.")
        is_picker = bool(source.get("libraryPicker"))
        if is_picker:
            if not session or progress.get("status") != "receiving":
                raise ValueError("This Picker import has ended.")
        elif source.get("type") != "library" or source.get("scope") != "select" or progress.get("status") != "receiving":
            raise ValueError("This Google Photos import has ended.")
        if not cull.read(batch / "picker-keys.json"):
            cull.write(batch / "progress.json", {**progress, "stage": "listing", "total": len(keys)})
    if is_picker and picker_call("selected", session=session["id"])["count"] != len(keys):
        raise ValueError("The completed Picker selection differs from the captured library IDs.")
    with cull.LOCK:
        progress = cull.read(batch / "progress.json")
        previous = cull.read(batch / "picker-keys.json")
        if progress.get("status") != "receiving" or (previous is not None and previous != keys):
            raise ValueError("This Google Photos import no longer matches the selected library IDs.")
        cull.write(batch / "picker-keys.json", keys)
        cull.write(batch / "progress.json", {**progress, "stage": "download", "total": len(keys)})
    return {"ok": True}


def finish(batch):
    with cull.LOCK:
        session = cull.read(batch / "picker.json")
        if not session or cull.read(batch / "source.json")["type"] != "picker" or (batch / "manifest.json").exists():
            raise ValueError("Open a new Google Photos selection.")
        if batch.name in cull.ACTIVE:
            return cull.read(batch / "progress.json", {"status": "importing", "stage": "selection"})
        stop = threading.Event()
        cull.ACTIVE[batch.name] = stop
        status = {"status": "importing", "stage": "selection"}
        cull.write(batch / "progress.json", status)
        threading.Thread(target=import_selection, args=(batch, session, stop), daemon=True).start()
        return status


def import_selection(batch, session, stop):
    try:
        if not (batch / "picker-media" / "import.json").exists():
            result = picker_call("fetch", session=session["id"], folder=str(batch), wait=True)
            if not result.get("selected"):
                cull.write(batch / "progress.json", {
                    "status": "picking", "message": "Finish selecting photos in Google Photos, then try importing again.",
                })
                return
        cull.write(batch / "progress.json", {"status": "running", "stage": "inventory", "cloud": True})
        cull.analyze(batch, stop)
    except subprocess.TimeoutExpired:
        cull.write(batch / "progress.json", {"status": "picking", "message": "Google Photos timed out. Try importing again."})
    except (OSError, ValueError, KeyError) as exc:
        cull.write(batch / "progress.json", {"status": "picking", "message": str(exc)})
    finally:
        with cull.LOCK:
            cull.ACTIVE.pop(batch.name, None)
