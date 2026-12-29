"""Import Google Photos library previews with the IDs needed for Trash."""
from base64 import b64decode
from binascii import Error as Base64Error
from datetime import date
from io import BytesIO
from tempfile import TemporaryDirectory
import re
from urllib.parse import urlsplit

PHOTO = re.compile(r"/(?:u/[0-9]+/)?photo/([A-Za-z0-9_-]+)")
ACCOUNT = re.compile(r"[a-f0-9]{64}")


def photo_link(value):
    url = urlsplit(value.strip())
    match = PHOTO.fullmatch(url.path)
    if url.scheme != "https" or url.netloc != "photos.google.com" or not match:
        raise ValueError("Paste a Google Photos single-photo link.")
    return {"id": match.group(1), "url": f"https://photos.google.com{url.path}"}


def valid_media_key(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,256}", value) is not None


def library_ids(item):
    media = item.get("mediaKey")
    dedup = item.get("dedupKey")
    account = item.get("account")
    if (not valid_media_key(media)
            or not isinstance(dedup, str) or not re.fullmatch(r"[!-~]{1,512}", dedup)
            or not isinstance(account, str) or not ACCOUNT.fullmatch(account)):
        raise ValueError("Google Photos did not provide valid library IDs.")
    return media, dedup, account


def start(body, *, picker=False):
    import cull
    from cull_presets import options

    limit = body.get("limit", cull.LIMIT)
    if type(limit) is not int or not 1 <= limit <= cull.LIMIT:
        raise ValueError(f"Choose between 1 and {cull.LIMIT} Google Photos images.")
    scope = body.get("scope", "select")
    if not isinstance(scope, str) or scope not in {"select", "year", "range"}:
        raise ValueError("Choose a valid Google Photos scan scope.")
    extra = {"scope": scope}
    if scope == "year":
        year = body.get("year")
        if type(year) is not int or not 1900 <= year <= 2100:
            raise ValueError("Choose a valid year between 1900 and 2100.")
        extra["year"] = year
    elif scope == "range":
        start_date, end_date = body.get("from"), body.get("to")
        if (not isinstance(start_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start_date)
                or not isinstance(end_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", end_date)
                or start_date > end_date):
            raise ValueError("Choose a valid date range.")
        try:
            date.fromisoformat(start_date)
            date.fromisoformat(end_date)
        except ValueError as exc:
            raise ValueError("Choose a valid calendar date range.") from exc
        extra.update({"from": start_date, "to": end_date})
    batch = cull.create_batch({"type": "library", "limit": limit, "libraryPicker": picker, "rankOnly": body.get("rankOnly") is True,
                               **extra, **options(body), "aiModel": body.get("aiModel", "")})
    run = batch / "library-media"
    (run / "photos").mkdir(mode=0o700, parents=True)
    cull.write(batch / "progress.json", {
        "status": "receiving", "stage": "selection" if (picker or scope == "select") else "download", "done": 0, "total": limit,
        "rankOnly": body.get("rankOnly") is True,
    })
    return {"id": batch.name}


def media_metadata(body):
    media, dedup, account = library_ids(body)
    name, date = body.get("name"), body.get("date", "")
    if not isinstance(name, str) or not 1 <= len(name) <= 255 or not isinstance(date, str) or len(date) > 40:
        raise ValueError("Invalid Google Photos media metadata.")
    item = {"mediaKey": media, "dedupKey": dedup, "account": account, "name": name, "date": date}
    slot = body.get("accountSlot")
    if isinstance(slot, str) and re.fullmatch(r"[0-9]{1,3}", slot):
        item["accountSlot"] = slot
    return item


def check_import(batch, item, picker=None):
    import cull

    source = cull.read(batch / "source.json")
    progress = cull.read(batch / "progress.json", {})
    if source["type"] != "library" or progress.get("status") != "receiving":
        raise ValueError("This library import has ended.")
    if picker is not None and bool(source.get("libraryPicker")) != picker:
        raise ValueError("This library import has ended.")
    allowed_keys = cull.read(batch / "picker-keys.json")
    if allowed_keys is not None and item["mediaKey"] not in allowed_keys:
        raise ValueError("This item was not in the confirmed Google Photos selection.")
    if (source.get("libraryPicker") or source.get("scope") == "select") and allowed_keys is None:
        raise ValueError("Confirm the Google Photos selection before importing images.")
    return source, progress


def store_media(batch, item, suffix, write_file, *, picker=None):
    import cull

    with cull.LOCK:
        source, progress = check_import(batch, item, picker)
        run = batch / "library-media"
        metadata = cull.read(run / "import.json", {})
        filename = cull.stable_id("library", item["account"], item["mediaKey"]) + suffix
        if filename in metadata:
            if metadata[filename]["dedupKey"] != item["dedupKey"]:
                raise ValueError("A Google Photos library ID changed during import.")
            return {"done": len(metadata)}
        if (len(metadata) >= source["limit"]
                or any(entry["account"] != item["account"] for entry in metadata.values())
                or any(entry["mediaKey"] == item["mediaKey"] for entry in metadata.values())):
            raise ValueError("The library import exceeds its scope.")
        write_file(run / "photos" / filename)
        metadata[filename] = item
        cull.write(run / "import.json", metadata)
        cull.write(batch / "progress.json", {**progress, "done": len(metadata)})
        return {"done": len(metadata)}


def receive(batch, body):
    from PIL import Image

    item = media_metadata(body)
    encoded = body.get("preview")
    if not isinstance(encoded, str) or len(encoded) > 1_500_000:
        raise ValueError("Invalid Google Photos preview.")
    try:
        data = b64decode(encoded, validate=True)
        with Image.open(BytesIO(data)) as image:
            if image.format != "JPEG" or max(image.size) > 1600:
                raise ValueError("Expected a Google Photos JPEG preview up to 1600 pixels.")
            image.verify()
    except (Base64Error, Image.DecompressionBombError) as exc:
        raise ValueError("Invalid Google Photos preview.") from exc
    return store_media(batch, item, ".jpg", lambda path: path.write_bytes(data))


MAX_FULL_SIZE_IMAGE = 100 * 1024 * 1024


def receive_original(batch, body, stream, size):
    from pathlib import Path
    from PIL import Image
    from pillow_heif import register_heif_opener

    item = {**media_metadata(body), "fullSize": True}
    dimensions = body.get("dimensions")
    if dimensions is not None and (not isinstance(dimensions, list) or len(dimensions) != 2
                                   or any(type(value) is not int or value < 1 for value in dimensions)):
        raise ValueError("Invalid Google Photos image dimensions.")
    check_import(batch, item)
    if not 0 < size <= MAX_FULL_SIZE_IMAGE:
        raise ValueError("Expected a Google Photos image of up to 100 MB.")

    with TemporaryDirectory(dir=batch) as directory:
        temporary = Path(directory) / "photo"
        remaining = size
        with temporary.open("wb") as output:
            while remaining:
                block = stream.read(min(remaining, 256 * 1024))
                if not block:
                    raise ValueError("The Google Photos image transfer was incomplete.")
                output.write(block)
                remaining -= len(block)
        try:
            register_heif_opener()
            with Image.open(temporary) as image:
                suffix = {"JPEG": ".jpg", "PNG": ".png", "HEIF": ".heic", "WEBP": ".webp"}.get(image.format)
                if not suffix:
                    return {"skipped": "Unsupported image format"}
                if dimensions and sorted(image.size) != sorted(dimensions):
                    return {"skipped": "Google Photos supplied a reduced-resolution image"}
                image.verify()
        except (OSError, Image.DecompressionBombError):
            return {"skipped": "Image could not be decoded"}
        # The import may have been cancelled during the upload.
        return store_media(batch, item, suffix, temporary.replace)


def finish(batch, body):
    import cull

    with cull.LOCK:
        source = cull.read(batch / "source.json")
        progress = cull.read(batch / "progress.json", {})
        if source["type"] != "library" or progress.get("status") != "receiving":
            raise ValueError("This library import has ended.")
        if body.get("cancel") is True:
            import vision_review
            vision_review.take(batch)
            cull.write(batch / "progress.json", {"status": "cancelled"})
        else:
            if not cull.read(batch / "library-media" / "import.json", {}):
                raise ValueError("Google Photos did not return any usable images.")
            cull.write(batch / "source.json", {**source, "importComplete": True})
            cull.launch(batch)
    return {"ok": True}


def plan(current):
    manifest = current.get("manifest", {})
    decisions = current["decisions"]
    if manifest.get("source") != "library":
        raise ValueError("Google Photos Trash requires photos imported with their library IDs.")
    choices = decisions["choices"]
    grouped = {key for group in manifest["groups"] if len(group["members"]) > 1 for key in group["members"]}
    targets = {key for key in grouped if choices.get(key) == "discard"}
    if not targets:
        raise ValueError("Propose at least one cloud photo for discard.")

    records = []
    seen = set()
    protected = set()
    for unit in manifest["units"]:
        file, = unit["files"]
        media, dedup, account = library_ids(file["cloud"])
        if unit["id"] not in targets:
            protected.add(dedup)
            continue
        if dedup in seen:
            raise ValueError("Multiple proposed discards refer to the same Google Photos item.")
        seen.add(dedup)
        records.append({"key": unit["id"], "filename": file["name"], "mediaKey": media,
                        "dedupKey": dedup, "account": account, "accountSlot": file["cloud"].get("accountSlot")})
    if protected & seen:
        raise ValueError("A proposed discard shares a Google Photos ID with another photo in the batch.")
    return {"version": decisions["version"], "items": records}
