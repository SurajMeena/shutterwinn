"""Versioned macOS Trash plans and recovery for the local review."""
from hashlib import file_digest
import json
import os
from pathlib import Path
import subprocess
import sys

import cull

NATIVE = Path(__file__).with_suffix(".swift")


def enabled():
    return sys.platform == "darwin" and os.environ.get("SHUTTERWINN_LOCAL_TRASH") == "1"


def native(action, *paths):
    proc = subprocess.run(["/usr/bin/swift", str(NATIVE), action, *map(str, paths)],
                          capture_output=True, text=True, timeout=60)
    if proc.returncode:
        raise ValueError(proc.stderr.strip() or "macOS rejected the Trash operation.")
    return json.loads(proc.stdout) if action == "trash" else None


def journal(batch):
    return cull.read(batch / "trash.json", {})


def plan(batch, version, excluded=()):
    if not enabled():
        raise ValueError("The macOS Trash pilot is disabled.")
    manifest = cull.read(batch / "manifest.json", {})
    review = cull.state(batch)
    current = review.get("decisions", {})
    groups = review.get("manifest", {}).get("groups", [])
    if manifest.get("source") != "local":
        raise ValueError("Choose a local photo batch.")
    if version != current["version"]:
        raise ValueError("The review changed. Open a fresh Trash list.")
    previous = journal(batch)
    choices = current["choices"]
    reviewable = {key for group in groups if group["type"] != "Ungrouped" for key in group["members"]}
    targets = {key for key, value in choices.items() if value == "discard" and key in reviewable} - set(excluded)
    if not targets:
        raise ValueError("Propose at least one local review unit for discard.")
    if targets.intersection(previous):
        raise ValueError("This list contains a previous Trash attempt. Review its result before continuing.")
    units = {u["id"]: u for u in manifest["units"]}
    moves = []
    for unit in manifest["units"]:
        key = unit["id"]
        if key not in targets:
            continue
        if unit["pairReview"]:
            raise ValueError("Resolve companion files for " + unit["files"][0]["name"] + " before moving it.")
        neighbors = [g for g in groups if key in g["members"] and len(g["members"]) > 1]
        keepers = {i for g in neighbors for i in g["members"] if choices.get(i) == "keep"}
        if neighbors and (not keepers or any(not keepers.intersection(g["members"]) for g in neighbors)):
            raise ValueError("Choose a retained photo in every group containing " + unit["files"][0]["name"])
        moves.append({"id": key, "files": unit["files"], "keepers": [units[i] for i in sorted(keepers)],
                      "singleton": not neighbors})
    token = cull.stable_id(batch.name, version, [m["id"] for m in moves])
    return token, moves


def describe(batch, version):
    token, moves = plan(batch, version)
    items = [{"id": unit["id"], "files": [{k: f[k] for k in ("name", "path", "bytes")} for f in unit["files"]],
              "keepers": [u["files"][0]["name"] for u in unit["keepers"]], "singleton": unit["singleton"]}
             for unit in moves]
    return {"token": token, "items": items}


def verify(file, check_companions=False):
    path = Path(file["path"])
    if path.is_symlink() or not path.is_file() or cull.fingerprint(path) != file["stamp"]:
        raise ValueError("The photo changed or is no longer available: " + path.name)
    with path.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != file["sha"]:
            raise ValueError("The photo bytes changed: " + path.name)
    if check_companions:
        extras = {".xmp", ".aae", ".mov", ".mp4"}
        if any(other.suffix.lower() in extras and other.stem.casefold() == path.stem.casefold()
               for other in path.parent.iterdir()):
            raise ValueError("A companion needs review: " + path.name)


def restore_one(record, destination=None):
    trash = Path(record["trash"])
    origin = Path(destination or record["original"])
    if origin.exists() or origin.is_symlink():
        raise ValueError("Restore destination already exists: " + origin.name)
    if trash.is_symlink() or not trash.is_file():
        raise ValueError("The photo is unavailable in macOS Trash.")
    if origin.parent.stat().st_dev != trash.stat().st_dev:
        raise ValueError("Choose a restore destination on the same volume.")
    with trash.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != record["sha"]:
            raise ValueError("The trashed file no longer matches the original bytes.")
    native("restore", trash, origin)
    record["restored"] = str(origin)


def execute(batch, body):
    with cull.LOCK:
        token, original = plan(batch, body["version"])
        if token != body["token"]:
            raise ValueError("The approved list is stale.")
        selected = set(body["selected"])
        confirmed = set(body["singletons"])
        moves = [unit for unit in original if unit["id"] in selected]
        if not moves or len(moves) != len(selected) or any(
            unit["singleton"] and unit["id"] not in confirmed for unit in moves
        ):
            raise ValueError("Confirm each selected singleton before moving it to Trash.")
        for unit in moves:
            for file in unit["files"]:
                verify(file, check_companions=True)
            for keeper in unit["keepers"]:
                for file in keeper["files"]:
                    verify(file)
        results = journal(batch)
        for unit in moves:
            outcome = results[unit["id"]] = {"state": "attempted", "files": []}
            try:
                for file in unit["files"]:
                    for keeper in unit["keepers"]:
                        for survivor in keeper["files"]:
                            verify(survivor)
                    verify(file, check_companions=True)
                    record = {"original": file["path"], "sha": file["sha"]}
                    outcome["files"].append(record)
                    cull.write(batch / "trash.json", results)
                    record["trash"] = native("trash", file["path"])
                    cull.write(batch / "trash.json", results)
                outcome["state"] = "moved"
            except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
                outcome["state"] = "needs reconciliation"
                outcome["error"] = str(exc)
                for record in reversed(outcome["files"]):
                    if "trash" in record:
                        try:
                            restore_one(record)
                        except (OSError, ValueError, subprocess.TimeoutExpired) as recovery:
                            record["recoveryError"] = str(recovery)
                        cull.write(batch / "trash.json", results)
                cull.write(batch / "trash.json", results)
                break
            cull.write(batch / "trash.json", results)
        return results


def restore(batch, key=None, folder=None):
    if not enabled():
        raise ValueError("The macOS Trash pilot is disabled.")
    with cull.LOCK:
        results = journal(batch)
        if key and key not in results:
            raise ValueError("Unknown Trash item.")
        destination_folder = Path(folder).expanduser().resolve(strict=True) if folder else None
        for unit in [results[key]] if key else results.values():
            for record in unit["files"]:
                if "trash" not in record or "restored" in record:
                    continue
                dest = destination_folder / Path(record["original"]).name if destination_folder else None
                try:
                    restore_one(record, dest)
                    record.pop("recoveryError", None)
                except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
                    record["recoveryError"] = str(exc)
                cull.write(batch / "trash.json", results)
            if all("restored" in r for r in unit["files"]) and unit["files"]:
                unit["state"] = "restored"
            cull.write(batch / "trash.json", results)
        return results
