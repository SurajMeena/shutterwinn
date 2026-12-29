"""Private, resumable photo analysis for ShutterWinn."""
from collections import defaultdict
from concurrent.futures import CancelledError, ThreadPoolExecutor, as_completed
from datetime import datetime
from functools import lru_cache
from hashlib import file_digest, sha256
from io import BytesIO
from itertools import combinations
import json
import math
import os
from pathlib import Path
import re
import subprocess
import threading
import time
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from cull_cloud import photo_link
from keeper_rank import PROFILE, QUALITY_PROFILE, compute_quality, portrait_rank, quality_rank, valid_number

ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / "work"
BATCHES = WORK / "culling"
RAW = {".dng", ".cr3", ".nef", ".arw"}
JPEG = {".jpg", ".jpeg"}
SUPPORTED = RAW | JPEG | {".png", ".heic", ".heif"}
LIMIT = 500
ACTIVE = {}
LOCK = threading.RLock()
ID = re.compile(r"[0-9a-f]{32}")
CACHE_VERSION = 2
BURST_PHASH_MAX_DISTANCE = 12
ZOOM_CAPTURE_WINDOW = 8


def read(path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def write(path, value):
    temporary = path.with_name(f".{uuid4().hex}.tmp")
    try:
        temporary.touch(mode=0o600, exist_ok=False)
        temporary.write_text(json.dumps(value, ensure_ascii=True, allow_nan=False))
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def stable_id(*values):
    return sha256(json.dumps(values).encode()).hexdigest()[:32]


def worker_count():
    cores = (getattr(os, "process_cpu_count", os.cpu_count)() or 1)
    try:
        memory = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, KeyError):
        memory = 0
    # Allow 768 MiB per decoder within one quarter of physical RAM.
    return max(1, min(cores, memory // (3 * 1024**3)))


def fingerprint(path):
    stat = path.stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]


def exif_signature(exif):
    exposure = exif.get_ifd(34665) if hasattr(exif, "get_ifd") else exif
    capture = exposure.get(36867) or exif.get(36867)
    camera = exposure.get(42033) or exposure.get(42035) or exif.get(272)
    make = exif.get(271)
    return [str(capture or ""), " ".join(str(part) for part in (make, camera) if part)]


def decode(path):
    from PIL import Image, ImageOps

    if path.suffix.lower() in RAW:
        try:
            import rawpy
        except ImportError as exc:
            raise ValueError("Install rawpy to read camera RAW files.") from exc
        with rawpy.imread(str(path)) as raw:
            sizes = raw.sizes
            native = [sizes.width, sizes.height]
            if sizes.flip in (5, 6):
                native.reverse()
            try:
                thumb = raw.extract_thumb()
            except (rawpy.LibRawNoThumbnailError, rawpy.LibRawUnsupportedThumbnailError):
                thumb = None
            if thumb is None:
                photo = Image.fromarray(raw.postprocess(half_size=True))
                return photo, native, ["", ""], "Half-size RAW render"
            if thumb.format == rawpy.ThumbFormat.JPEG:
                with Image.open(BytesIO(thumb.data)) as original:
                    return (ImageOps.exif_transpose(original).convert("RGB"), native,
                            exif_signature(original.getexif()), "Embedded RAW preview")
            return Image.fromarray(thumb.data).convert("RGB"), native, ["", ""], "Embedded RAW preview"
    with Image.open(path) as original:
        photo = ImageOps.exif_transpose(original).convert("RGB")
        return photo, list(photo.size), exif_signature(original.getexif()), "Decoded image"


def inspect(batch, path, cloud):
    import imagehash
    from PIL import ImageFilter, ImageStat

    if cloud and "mediaKey" in cloud:
        key = stable_id("library", cloud["account"], cloud["mediaKey"])
    else:
        key = stable_id("picker", cloud["pickerId"]) if cloud else stable_id("file", str(path))
    cache = batch / "files" / f"{key}.json"
    stamp = fingerprint(path)
    saved = read(cache)
    if saved and saved["stamp"] == stamp and saved["version"] == CACHE_VERSION and saved["cloud"] == cloud:
        if (batch / "previews" / f"{key}.jpg").exists():
            return saved
    with path.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    image, native, exif, preview_kind = decode(path)
    if cloud and "mediaKey" in cloud and not cloud.get("fullSize"):
        preview_kind = "Google Photos preview"
    image.thumbnail((1600, 1600))
    quick = image.copy()
    quick.thumbnail((480, 480))
    gray = quick.convert("L")
    edges = gray.filter(ImageFilter.FIND_EDGES)
    focus = (ImageStat.Stat(edges.crop((1, 1, edges.width - 1, edges.height - 1))).mean[0]
             if min(edges.size) > 2 else 0.0)
    histogram = gray.histogram()
    clipping = (sum(histogram[:4]) + sum(histogram[-4:])) / (gray.width * gray.height)
    record = {
        "id": key, "path": str(path), "name": cloud["name"] if cloud else path.name, "cloud": cloud,
        "stamp": stamp, "version": CACHE_VERSION, "sha": digest, "bytes": stamp[2],
        "size": native, "previewSize": list(image.size), "previewKind": preview_kind,
        "capture": cloud.get("date", "") if cloud else exif[0], "camera": exif[1],
        "phash": str(imagehash.phash(quick)), "focus": round(focus, 3), "clipping": round(clipping, 4),
        "quality": compute_quality(image),
        "ext": path.suffix.lower(),
    }
    if stamp != fingerprint(path):
        raise ValueError("The file changed while it was being analyzed.")
    temp = batch / "previews" / f"{key}.tmp"
    image.save(temp, "JPEG", quality=88, optimize=True)
    temp.replace(temp.with_suffix(".jpg"))
    write(cache, record)
    return record


def inventory(batch, source):
    if source["type"] == "picker":
        run_name = source.get("run")
        if run_name and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", run_name):
            raise ValueError("Invalid Picker batch name.")
        run = WORK / "imports" / run_name if run_name else batch / "picker-media"
        metadata = read(run / "import.json")
        if not metadata or not (run / "photos").is_dir():
            raise ValueError("Finish the Google Photos selection first.")
        return ([(p, metadata[p.name]) for p in sorted((run / "photos").iterdir())
                 if p.name in metadata and p.is_file() and not p.is_symlink()],
                read(run / "import-skipped.json", []))
    if source["type"] == "library":
        run = batch / "library-media"
        metadata = read(run / "import.json", {})
        order = {key: index for index, key in enumerate(read(batch / "picker-keys.json", []))}
        entries = sorted(metadata.items(), key=lambda entry: order.get(entry[1]["mediaKey"], len(order)))
        return [(run / "photos" / name, item) for name, item in entries], []
    folder = Path(source["folder"]).expanduser().resolve(strict=True)
    if not folder.is_dir() or any(p.suffix == ".photoslibrary" for p in (folder, *folder.parents)):
        raise ValueError("Choose a folder of exported photos.")
    if source.get("files"):
        paths = [Path(p).expanduser().resolve(strict=True) for p in source["files"]]
        if any(not p.is_relative_to(folder) or any(part.endswith(".photoslibrary") for part in p.parts)
               for p in paths):
            raise ValueError("Selected files must be inside the chosen folder.")
    else:
        paths = folder.rglob("*") if source.get("recursive") else folder.iterdir()
    selected, skipped = [], []
    for path in sorted(set(paths)):
        if not path.is_file() or path.is_symlink() or any(p.suffix == ".photoslibrary" for p in path.parents):
            continue
        if path.suffix.lower() in SUPPORTED:
            selected.append((path, None))
        elif not path.name.startswith("."):
            skipped.append({"name": path.name, "reason": "Unsupported file or companion"})
    return selected, skipped


def review_units(records, skipped):
    stems = defaultdict(list)
    for item in records:
        path = Path(item["path"])
        stems[(path.parent, path.stem.casefold())].append(item)
    units = []
    for files in stems.values():
        raws = [f for f in files if f["ext"] in RAW]
        jpegs = [f for f in files if f["ext"] in JPEG]
        companions = bool(raws and jpegs)
        paired = False
        if len(raws) == len(jpegs) == 1:
            raw, jpeg = raws[0], jpegs[0]
            paired = bool(raw["camera"] and raw["camera"] == jpeg["camera"] and raw["capture"]
                          and raw["capture"] == jpeg["capture"] and not raw["cloud"] and not jpeg["cloud"])
        sets = [[jpegs[0], raws[0]]] if paired else [[f] for f in files]
        for members in sets:
            primary = members[0]
            reason = "Check RAW/JPEG pairing" if companions and not paired else ""
            if any(Path(s["name"]).stem.casefold() == Path(primary["name"]).stem.casefold() and
                   Path(s["name"]).suffix.lower() in {".mov", ".xmp", ".aae"} for s in skipped):
                reason = reason or "Possible sidecar or motion companion"
            units.append({
                "id": stable_id(*(f["id"] for f in members)), "files": members,
                "primary": primary["id"], "pairReview": reason,
            })
    return units


def ordered(units):
    return sorted(units, key=lambda u: (-u["files"][0]["focus"], -u["files"][0]["size"][0] *
                                        u["files"][0]["size"][1], u["id"]))


def exact_sets(units):
    exact = defaultdict(list)
    for unit in units:
        exact[tuple(sorted((file["bytes"], file["sha"]) for file in unit["files"]))].append(unit)
    return exact.values()


@lru_cache(maxsize=96)
def comparison_preview(path):
    from PIL import Image

    with Image.open(path) as source:
        bitmap = source.convert("RGB")
    bitmap.thumbnail((256, 256), Image.Resampling.LANCZOS)
    return bitmap


def verified_copy(previews, a, b):
    """Conservative aligned comparison for visually identical, same-framing renders."""
    from PIL import Image, ImageChops, ImageStat

    capture_a, capture_b = (unit["files"][0]["capture"] for unit in (a, b))
    if not previews or (capture_a and capture_b and capture_a != capture_b):
        return False
    left = comparison_preview(previews / f"{a['primary']}.jpg")
    right = comparison_preview(previews / f"{b['primary']}.jpg")
    if abs(left.width / left.height - right.width / right.height) > .012:
        return False
    dims = (min(left.width, right.width), min(left.height, right.height))
    if min(dims) < 32:
        return False
    difference = ImageChops.difference(
        left.resize(dims, Image.Resampling.LANCZOS), right.resize(dims, Image.Resampling.LANCZOS),
    )
    if max(ImageStat.Stat(difference).mean) > 1.2:
        return False
    pixels = dims[0] * dims[1]
    return all(sum(band.histogram()[19:]) <= pixels * .002 for band in difference.split())



def capture_gap(a, b):
    dates = []
    for unit in (a, b):
        value = unit["files"][0]["capture"] or ""
        try:
            stamp = datetime.strptime(value[:19], "%Y:%m:%d %H:%M:%S") if value[4:5] == ":" else (
                datetime.fromisoformat(value.replace("Z", "+00:00"))
            )
        except ValueError:
            return None
        dates.append(stamp)
    try:
        return abs((dates[0] - dates[1]).total_seconds())
    except TypeError:
        return None


def time_matches(a, b, seconds=3):
    gap = capture_gap(a, b)
    return gap is not None and gap <= seconds


def feature_matches(matcher, left, right, ratio, mutual=False):
    def accepted(a, b):
        return [pair[0] for pair in matcher.knnMatch(a, b, k=2)
                if len(pair) == 2 and pair[0].distance < ratio * pair[1].distance]

    forward = accepted(left, right)
    if not mutual:
        return forward
    reverse = {m.queryIdx: m.trainIdx for m in accepted(right, left)}
    return [m for m in forward if reverse.get(m.trainIdx) == m.queryIdx]


def scene_verifier(previews, *, zoom=False):
    try:
        import cv2
        import numpy as np
    except ImportError:
        return None

    if zoom and not hasattr(cv2, "SIFT_create"):
        return None
    detector = cv2.SIFT_create(nfeatures=1500) if zoom else cv2.ORB_create(nfeatures=450)
    matcher = cv2.BFMatcher(cv2.NORM_L2 if zoom else cv2.NORM_HAMMING)
    edge_size = 1000 if zoom else 512

    @lru_cache(maxsize=96)
    def features(key):
        from PIL import Image

        with Image.open(previews / f"{key}.jpg") as original:
            gray = original.convert("L")
        gray.thumbnail((edge_size, edge_size))
        points, descriptors = detector.detectAndCompute(np.asarray(gray), None)
        return points, descriptors, gray.size

    def verify(a, b):
        points_left, left, size = features(a["primary"])
        points_right, right, right_size = features(b["primary"])
        if left is None or right is None or min(len(left), len(right)) < 12:
            return False
        matches = feature_matches(matcher, left, right, .72)
        if len(matches) < 12:
            return False
        source = np.float32([points_left[m.queryIdx].pt for m in matches])
        target = np.float32([points_right[m.trainIdx].pt for m in matches])
        if zoom:
            transform, mask = cv2.estimateAffinePartial2D(source, target, method=cv2.RANSAC)
            if transform is None:
                return False
            scale = float(np.linalg.norm(transform[0, :2]))
            if not .25 <= scale <= 4:
                return False
        else:
            _, mask = cv2.findHomography(source, target, cv2.RANSAC, 3.0)
        if mask is None:
            return False
        accepted = mask.ravel().astype(bool)
        count = int(np.count_nonzero(accepted))
        if count < (18 if zoom else 12) or count < len(matches) * .65:
            return False
        coverage = cv2.contourArea(cv2.convexHull(source[accepted])) / math.prod(size)
        if not zoom:
            return coverage >= .12
        other_coverage = cv2.contourArea(cv2.convexHull(target[accepted])) / math.prod(right_size)
        return max(coverage, other_coverage) >= .14 and min(coverage, other_coverage) >= .04

    return verify


def grouped(units, rank_only, previews=None, report=None, *, similarity="similar-shots"):
    def group(kind, members, reason):
        return {"id": stable_id(kind, *(sorted(u["id"] for u in members))),
                "type": kind, "members": [u["id"] for u in members], "reason": reason}
    if rank_only:
        return [group("User-supplied sets", units, "Ranked using estimated whole-image detail and resolution.")]
    exact = exact_sets(units)
    groups = [group("Exact byte matches", items, "All corresponding files have the same length and SHA-256.")
              for items in exact if len(items) > 1]
    reps = [ordered(items)[0] for items in exact]
    edges = set()
    alignment_budget = 12 * len(reps)
    aligned = set()
    scenes = set()
    verify_scene = scene_verifier(previews) if previews and similarity != "near-identical" else None
    scene_budget = 8 * len(reps)
    verify_zoom = scene_verifier(previews, zoom=True) if previews and similarity != "near-identical" else None
    zoom_budget = 4 * len(reps)
    zoom_matches = set()
    total = math.comb(len(reps), 2)
    if report:
        report("compare", done=0, total=total)
    for done, (a, b) in enumerate(combinations(reps, 2), 1):
        left, right = a["files"][0], b["files"][0]
        distance = (int(left["phash"], 16) ^ int(right["phash"], 16)).bit_count()
        edge = frozenset((a["id"], b["id"]))
        in_burst_window = (similarity != "near-identical" and distance <= BURST_PHASH_MAX_DISTANCE
                           and time_matches(a, b))
        if distance <= 5 or in_burst_window:
            edges.add(edge)
            if alignment_budget and distance <= 5 and len(a["files"]) == len(b["files"]) == 1:
                alignment_budget -= 1
                if verified_copy(previews, a, b):
                    aligned.add(edge)
            if similarity == "near-identical" and edge not in aligned:
                edges.discard(edge)
            if verify_scene and scene_budget and in_burst_window and edge not in aligned:
                scene_budget -= 1
                if verify_scene(a, b):
                    scenes.add(edge)
        cameras_agree = not (left["camera"] and right["camera"]) or left["camera"] == right["camera"]
        if (verify_zoom and zoom_budget and cameras_agree and edge not in aligned and edge not in scenes
                and time_matches(a, b, ZOOM_CAPTURE_WINDOW)):
            zoom_budget -= 1
            if verify_zoom(a, b):
                edges.add(edge)
                scenes.add(edge)
                zoom_matches.add(edge)
        if report and (done % 64 == 0 or done == total):
            report("compare", done=done, total=total)
    if report:
        report("group")
    clusters = []
    for unit in reps:
        cluster = next((c for c in clusters if all(frozenset((u["id"], unit["id"])) in edges for u in c)), None)
        if cluster is None:
            clusters.append([unit])
        else:
            cluster.append(unit)
    for cluster in clusters:
        if len(cluster) < 2:
            continue
        if all(frozenset((a["id"], b["id"])) in aligned for a, b in combinations(cluster, 2)):
            groups.append(group("Near duplicates", cluster, "Same framing and closely aligned pixels. Review for edits or expression changes."))
        elif all(frozenset((a["id"], b["id"])) in scenes for a, b in combinations(cluster, 2)):
            zoom = any(frozenset((a["id"], b["id"])) in zoom_matches for a, b in combinations(cluster, 2))
            reason = ("Capture times and scale-aware matches agree in the overlapping scene. Review both framings."
                      if zoom else "Capture times and matched scene features agree. Subject pose is unverified.")
            groups.append(group("Similar groups", cluster, reason))
        else:
            groups.append(group("Needs review", cluster, "Visual retrieval found related frames. Copy and burst status are unverified."))
    grouped_ids = {i for g in groups for i in g["members"]}
    for unit in units:
        file = unit["files"][0]
        if unit["pairReview"]:
            groups.append(group("Needs review", [unit], unit["pairReview"]))
        elif file["size"][0] * file["size"][1] < 2_000_000:
            groups.append(group("Quality flags", [unit], "The native image contains fewer than 2 megapixels."))
        elif unit["id"] not in grouped_ids:
            groups.append(group("Ungrouped", [unit], "No verified equivalent was found."))
    return groups



def match_indices(references, candidates):
    """SFace unit vectors. Reject uncertain or competing matches for each person."""
    matched = []
    for ref in references:
        scores = sorted(((float(ref @ vector), i) for i, vector in candidates.items()), reverse=True)
        if not scores or scores[0][0] < .48 or (len(scores) > 1 and scores[0][0] - scores[1][0] < .08):
            return []
        matched.append(scores[0][1])
    return matched if len(set(matched)) == len(matched) else []


def match_faces(batch, body):
    import cv2
    import numpy as np

    manifest = state(batch)["manifest"]
    files = {u["id"]: next(f for f in u["files"] if f["id"] == u["primary"]) for u in manifest["units"]}
    group = next((g for g in manifest["groups"] if g["id"] == body.get("group")), None)
    source, indices = body.get("source"), body.get("indices")
    if (not group or source not in files or not isinstance(indices, list) or not indices
            or any(type(i) is not int or not 0 <= i < len(files[source].get("faces", [])) for i in indices)
            or len(set(indices)) != len(indices)):
        raise ValueError("Choose faces from a photo in this batch.")
    models = Path(os.environ.get("SHUTTERWINN_FACET_DIR", WORK / ".facet")).expanduser() / "pretrained_models"
    try:
        detector = cv2.FaceDetectorYN.create(str(models / "face_detection_yunet_2023mar.onnx"), "", (320, 320), .3)
        recognizer = cv2.FaceRecognizerSF.create(str(models / "face_recognition_sface_2021dec.onnx"), "")

        def vectors(file):
            faces = file.get("faces")
            if not faces:
                return {}
            image = cv2.imread(str(batch / "previews" / (file["id"] + ".jpg")))
            if image is None:
                return {}
            h, w = image.shape[:2]
            # Reproduce Facet's YuNet scale and associate by box, never by detection order.
            scale = min(1., 1280 / max(w, h))
            small = cv2.resize(image, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
            detector.setInputSize(small.shape[1::-1])
            _, rows = detector.detect(small)
            result = {}
            if rows is None:
                return result
            rows[:, :14] /= scale
            boxes = rows[:, :4].copy()
            boxes[:, 2:] += boxes[:, :2]
            boxes = np.clip(boxes / [w, h, w, h], 0, 1)
            for i, face in enumerate(faces):
                box = np.array(face["box"])
                error = np.abs(boxes - box).max(axis=1)
                j = error.argmin()
                if error[j] > max(.003, .1 * min(box[2:] - box[:2])):
                    continue
                crop = recognizer.alignCrop(image, rows[j])
                vector = recognizer.feature(crop).flatten()
                norm = np.linalg.norm(vector)
                if norm > 0:
                    result[i] = vector / norm
            return result

        known = vectors(files[source])
        if any(i not in known for i in indices):
            raise ValueError("Could not verify the selected faces. Try another frame.")
        refs = [known[i] for i in indices]
        return {key: indices if key == source else match_indices(refs, vectors(files[key]))
                for key in group["members"]}
    except cv2.error as exc:
        raise ValueError("Face matching requires the local YuNet and SFace models.") from exc


def face_observations(batch, units, groups, workers, stop, report):
    checkout = Path(os.environ.get("SHUTTERWINN_FACET_DIR", WORK / ".facet")).expanduser().resolve()
    worker = Path(__file__).with_name("facet_worker.py")
    interpreter = checkout / "venv" / "bin" / "python"
    models = checkout / "pretrained_models"
    required = ("face_detection_yunet_2023mar.onnx", "face_recognition_sface_2021dec.onnx", "face_landmarker.task")
    if not interpreter.is_file() or not all((models / name).is_file() for name in required):
        return False
    by_id = {unit["id"]: unit["files"][0] for unit in units}
    eligible = {key for group in groups if group["type"] not in {"Exact byte matches", "Ungrouped"}
                for key in group["members"]}
    candidates = {}
    for key in sorted(eligible):
        file = by_id[key]
        candidates.setdefault(file["sha"], file["id"])
    if not candidates:
        return False
    total = len(candidates)
    report("faces", done=0, total=total)
    # Pass the worker settings in its own environment rather than changing this server's environment.
    request = batch / "face-input.json"
    result = batch / "face-output.json"
    progress = batch / "face-progress.json"
    progress.unlink(missing_ok=True)
    write(request, {key: str(batch / "previews" / f"{key}.jpg") for key in candidates.values()})
    environment = {**os.environ, "FACET_MODELS_DIR": str(models), "FACET_LICENSING_MODE": "commercial",
                   "SHUTTERWINN_FACE_THREADS": str(workers), "HF_HUB_OFFLINE": "1",
                   "MPLCONFIGDIR": str(batch / "matplotlib"), "MPLBACKEND": "Agg"}
    try:
        with subprocess.Popen([str(interpreter), str(worker),
                               str(checkout), str(request), str(result), str(progress)], cwd=checkout, env=environment,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
            deadline = time.monotonic() + 180
            reported = None
            while process.poll() is None:
                if stop.wait(.2) or time.monotonic() >= deadline:
                    process.kill()
                    return False
                value = read(progress, {})
                if value and value != reported:
                    report("faces", **value)
                    reported = value
            if process.returncode:
                return False
        report("faces", done=total, total=total, phase="scoring")
        measurements = read(result, {})
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    finally:
        request.unlink(missing_ok=True)
        result.unlink(missing_ok=True)
        progress.unlink(missing_ok=True)
        progress.with_suffix(".tmp").unlink(missing_ok=True)
    for key in eligible:
        file = by_id[key]
        measures = measurements.get(candidates[file["sha"]], {})
        file["faces"] = measures.get("face_regions", [])
        file["facet"] = {name: value for name, value in measures.items()
                         if name in {"sharpness", "exposure", "faces", "eyes_open", "eye_sharpness", "composition", "smile"} and valid_number(value)}
        if type(measures.get("blink")) is bool:
            file["facet"]["blink"] = measures["blink"]
    return True


def rank_keepers(units, groups, face_status, report, *, profile=None):
    by_id = {unit["id"]: unit for unit in units}
    total = len(groups)
    report("suggest", faceAnalysis=face_status, done=0, total=total)
    for done, group in enumerate(groups, 1):
        members = [by_id[key] for key in group["members"]]
        if group["type"] == "Exact byte matches":
            members = ordered(members)
        elif (face_status and group["type"] in {"User-supplied sets", "Near duplicates"}
                and all(unit["files"][0].get("facet", {}).keys() >= {"sharpness", "exposure"} for unit in members)):
            def facet_rank(unit):
                scores = unit["files"][0]["facet"]
                return -.75 * scores["sharpness"] - .25 * scores["exposure"], unit["id"]

            members = sorted(members, key=facet_rank)
            group["keeperRanking"] = "facet"
            group["reason"] += " Local Facet sharpness and exposure inform the ranking."
        else:
            ranked, evidence = quality_rank(members)
            if ranked is not None:
                members = ranked
                group["keeperRanking"] = QUALITY_PROFILE
                group["keeperEvidence"] = evidence
            else:
                members = ordered(members)
        if profile == PROFILE and face_status and group["type"] in {"Similar groups", "Near duplicates", "User-supplied sets"}:
            members, evidence = portrait_rank(members)
            if evidence:
                group["keeperEvidence"] = evidence
        group["members"] = [unit["id"] for unit in members]
        report("suggest", faceAnalysis=face_status, done=done, total=total)


def analyze(batch, stop):
    import vision_review
    cfg = read(batch / "source.json")
    state_path = batch / "progress.json"
    previous_stage, last_update = None, 0.0
    cloud = (batch / "picker.json").is_file()

    def report(stage, **counts):
        nonlocal previous_stage, last_update
        if stop.is_set():
            raise CancelledError()
        now = time.monotonic()
        if stage != previous_stage or now - last_update >= .2 or (
                "done" in counts and counts["done"] == counts["total"]):
            write(state_path, {"status": "running", "stage": stage, "rankOnly": bool(cfg.get("rankOnly")), "cloud": cloud,
                               "aiReview": cfg.get("aiReview") is True and not cfg.get("rankOnly"), **counts})
            previous_stage, last_update = stage, now

    done, total = 0, 0
    try:
        report("inventory")
        entries, skipped = inventory(batch, cfg)
        total = len(entries)
        if not entries:
            raise ValueError("The selection contains no supported photos.")
        if len(entries) > LIMIT * 2:
            raise ValueError("Split the selection into batches of at most 500 review units.")
        workers = worker_count()
        from pillow_heif import register_heif_opener
        register_heif_opener()
        report("inspect", done=0, total=total)

        def examine(entry):
            if stop.is_set():
                raise CancelledError()
            path, cloud = entry
            try:
                return inspect(batch, path, cloud), None
            except (OSError, ValueError, RuntimeError) as exc:
                return None, {"name": cloud["name"] if cloud else path.name, "reason": str(exc)}

        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(examine, entry) for entry in entries]
            try:
                for done, _ in enumerate(as_completed(futures), 1):
                    report("inspect", done=done, total=total)
            finally:
                for future in futures:
                    future.cancel()
        records = []
        for future in futures:
            record, error = future.result()
            if record:
                records.append(record)
            else:
                skipped.append(error)
        if not records:
            write(batch / "issues.json", skipped)
            raise ValueError("No photos could be decoded.")
        report("organize")
        units = review_units(records, skipped)
        if len(units) > LIMIT:
            raise ValueError(f"Found {len(units)} review units. Split the selection at 500 units.")
        if cfg.get("rankOnly"):
            report("rank")
            report("group")
        similarity = cfg.get("similarity", "similar-shots")
        groups = grouped(units, cfg.get("rankOnly"), batch / "previews", report=report, similarity=similarity)
        ai_status = None
        if not cfg.get("rankOnly") and (similarity == "same-scene" or
                                        (similarity == "similar-shots" and cfg.get("aiReview") is True)):
            from cull_edge_review import edge_review
            groups, ai_status = edge_review(batch, units, groups, cfg, stop, report, use_model=cfg.get("aiReview") is True)
        face_status = face_observations(batch, units, groups, workers, stop, report)
        rank_keepers(units, groups, face_status, report, profile=cfg.get("keeperRanking"))
        report("review", faceAnalysis=face_status)
        write(batch / "manifest.json", {
            "id": batch.name, "source": cfg["type"], "units": units, "groups": groups,
            "skipped": skipped, "fileCount": len(records), "workers": workers, "backend": "Rank only" if cfg.get("rankOnly") else "Perceptual hash",
            "aiReview": ai_status if cfg.get("aiReview") else None,
            "similarity": similarity,
            "initialTogether": cfg.get("initialTogether", []) if similarity == "same-scene" and not cfg.get("rankOnly") else [],
            "localFaceAnalysis": face_status, "created": datetime.now().astimezone().isoformat(),
        })
        write(state_path, {"status": "ready", "done": len(entries), "total": len(entries)})
    except CancelledError:
        write(state_path, {"status": "cancelled", "done": done, "total": total})
    except Exception as exc:
        write(state_path, {"status": "error", "error": str(exc), "issues": read(batch / "issues.json", [])})
    finally:
        vision_review.take(batch)
        comparison_preview.cache_clear()
        with LOCK:
            ACTIVE.pop(batch.name, None)


def native_photo(batch, key):
    item = read(batch / "files" / f"{key}.json")
    if not item or item["previewKind"] != "Decoded image":
        raise ValueError("Native detail is unavailable for this preview.")
    path = Path(item["path"])
    if path.suffix.lower() in RAW or fingerprint(path) != item["stamp"]:
        raise ValueError("The original changed after analysis or only has a RAW preview.")
    if path.suffix.lower() in {".heic", ".heif"}:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    photo, _, _, _ = decode(path)
    if fingerprint(path) != item["stamp"]:
        raise ValueError("The original changed while it was opened.")
    return photo


def native_detail(batch, key):
    output = BytesIO()
    native_photo(batch, key).save(output, "JPEG", quality=92)
    return output.getvalue()


def optional_native_crop(batch, key, coordinates):
    photo = native_photo(batch, key)
    x, y = coordinates
    width, height = min(photo.width, 768), min(photo.height, 768)
    left = max(0, min(photo.width - width, round(x * photo.width - width / 2)))
    top = max(0, min(photo.height - height, round(y * photo.height - height / 2)))
    output = BytesIO()
    photo.crop((left, top, left + width, top + height)).save(output, "JPEG", quality=92)
    return output.getvalue()


def launch(batch):
    with LOCK:
        source = read(batch / "source.json")
        if source["type"] == "library" and not source.get("importComplete"):
            raise ValueError("Finish importing the Google Photos previews first.")
        if batch.name in ACTIVE:
            raise ValueError("The batch is already processing.")
        if (batch / "manifest.json").exists():
            raise ValueError("This batch is ready for review.")
        stop = threading.Event()
        ACTIVE[batch.name] = stop
        write(batch / "progress.json", {"status": "running", "stage": "inventory"})
        threading.Thread(target=analyze, args=(batch, stop), daemon=True).start()


def create(body):
    kind = body.get("type")
    if kind not in {"local", "picker"}:
        raise ValueError("Choose a source for the batch.")
    if kind == "local" and not body.get("folder"):
        raise ValueError("Choose a folder.")
    if kind == "picker" and not body.get("run"):
        raise ValueError("Choose an imported Picker batch.")
    from cull_presets import options
    batch = create_batch({**body, **options(body)})
    launch(batch)
    return {"id": batch.name}


def create_batch(source):
    import vision_review
    source = source.copy()
    auth = vision_review.credentials(source)
    source.pop("aiKey", None)
    model = source.get("aiModel", "")
    if not isinstance(model, str) or len(model) > 4096:
        raise ValueError("Choose a valid local model folder.")
    BATCHES.mkdir(mode=0o700, parents=True, exist_ok=True)
    batch = BATCHES / uuid4().hex
    batch.mkdir(mode=0o700)
    for name in ("files", "previews"):
        (batch / name).mkdir(mode=0o700)
    write(batch / "source.json", source)
    if auth:
        vision_review.remember(batch, auth["aiKey"])
    return batch


def location(key):
    if not ID.fullmatch(key) or not (BATCHES / key / "source.json").is_file():
        raise ValueError("Batch not found.")
    return BATCHES / key


def state(batch):
    progress = read(batch / "progress.json", {"status": "interrupted"})
    with LOCK:
        if progress["status"] in {"running", "importing"} and batch.name not in ACTIVE:
            progress = {"status": "interrupted"}
    picker = read(batch / "picker.json")
    if picker and progress["status"] in {"picking", "interrupted"}:
        return {**progress, "status": "picking", "pickerUrl": picker["url"]}
    manifest = read(batch / "manifest.json")
    if manifest:
        for unit in manifest["units"]:
            for file in unit["files"]:
                file.pop("path", None)
                file.pop("stamp", None)
        decisions = read(batch / "decisions.json", {"version": 0, "choices": {}, "counts": {},
                                                  "links": {}, "notes": {}, "splits": {}, "defaultCount": 1})
        from cull_presets import effective_groups
        manifest["groups"] = effective_groups(manifest, decisions)
        manifest["similarity"] = decisions.get("grouping", {}).get("preset", manifest.get("similarity", "similar-shots"))
        manifest["aiReview"] = decisions.get("grouping", {}).get("aiReview", manifest.get("aiReview"))
        return {**progress, "status": "ready", "manifest": manifest, "decisions": decisions}
    return progress


def update(batch, body):
    with LOCK:
        current = state(batch)
        if "manifest" not in current:
            raise ValueError("Wait for analysis to finish.")
        decisions = current["decisions"]
        if body.get("version") != decisions["version"]:
            raise ValueError("Decisions changed in another tab. Reload the batch.")
        ids = {u["id"] for u in current["manifest"]["units"]}
        original_groups = {g["id"]: set(g["members"]) for g in read(batch / "manifest.json")["groups"]}
        original_groups.update({g["id"]: set(g["members"]) for g in decisions.get("grouping", {}).get("groups", [])})
        groups = set(original_groups) | {g["id"] for g in current["manifest"]["groups"]}
        choices, counts, default = body["choices"], body["counts"], body["defaultCount"]
        if not set(choices) <= ids or any(v not in {"keep", "discard", "flag", "undecided"} for v in choices.values()):
            raise ValueError("Unknown review decision.")
        if not (set(counts) - decisions["counts"].keys()) <= groups or any(type(v) is not int or v < 1 for v in [*counts.values(), default]):
            raise ValueError("Keeper counts must be positive integers.")
        links = body.get("links", decisions.get("links", {}))
        if not isinstance(links, dict) or not set(links) <= ids:
            raise ValueError("Unknown Google Photos link.")
        links = {key: photo_link(value)["url"] for key, value in links.items() if value}
        notes = body.get("notes", decisions.get("notes", {}))
        if not isinstance(notes, dict) or not set(notes) <= ids or any(
            not isinstance(note, str) or len(note) > 1000 for note in notes.values()
        ):
            raise ValueError("Keep review notes within 1000 characters.")
        splits = body.get("splits", decisions.get("splits", {}))
        if not isinstance(splits, dict) or any(
            removed != decisions.get("splits", {}).get(key) and (
                key not in original_groups or not isinstance(removed, list) or
                not set(removed) < original_groups[key] or len(set(removed)) != len(removed))
            for key, removed in splits.items()
        ):
            raise ValueError("Leave at least one member in the original group.")
        value = {**decisions, "version": decisions["version"] + 1, "choices": choices, "counts": counts,
                 "links": links, "notes": notes, "splits": splits, "defaultCount": default}
        write(batch / "decisions.json", value)
        return value


def export(batch):
    current = state(batch)
    manifest = current.get("manifest")
    if not manifest:
        raise ValueError("Wait for analysis to finish.")
    choices = current["decisions"]["choices"]
    result = []
    for unit in manifest["units"]:
        if unit["id"] not in choices:
            continue
        related = [g for g in manifest["groups"] if unit["id"] in g["members"]]
        counterparts = sorted({i for group in related for i in group["members"] if choices.get(i) == "keep"})
        result.append({"id": unit["id"], "decision": choices[unit["id"]], "retained": counterparts,
                       "reasons": [g["reason"] for g in related], "note": current["decisions"].get("notes", {}).get(unit["id"], ""),
                       "files": [
                           {k: f[k] for k in ("id", "name", "cloud", "sha", "bytes", "capture")} for f in unit["files"]
                       ]})
    return {"batch": batch.name, "version": current["decisions"]["version"], "decisions": result}


def agent_packet(batch, selection):
    current = state(batch)
    manifest = current.get("manifest")
    if not manifest:
        raise ValueError("Wait for analysis to finish.")
    if not isinstance(selection, list) or not 1 <= len(selection) <= 4:
        raise ValueError("Choose one to four frames for the review packet.")
    units = {unit["id"]: unit for unit in manifest["units"]}
    if len(set(selection)) != len(selection) or not set(selection) <= units.keys():
        raise ValueError("The packet contains an invalid frame.")
    output = BytesIO()
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as packet:
        facts = []
        for index, key in enumerate(selection, 1):
            unit = units[key]
            file = unit["files"][0]
            frame = f"frame-{index}.jpg"
            packet.write(batch / "previews" / f"{unit['primary']}.jpg", frame)
            facts.append({"frame": frame, "nativeSize": file["size"],
                          "estimatedDetail": file["focus"], "clippedFraction": file["clipping"],
                          **({"qualityMetrics": file["quality"]} if "quality" in file else {}),
                          "preview": file["previewKind"]})
        packet.writestr("frames.json", json.dumps(facts, indent=2))
    return output.getvalue()
