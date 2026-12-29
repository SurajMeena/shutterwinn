"""Review uncertain same-scene candidates with optional local or cloud vision."""
from collections import Counter
from concurrent.futures import CancelledError
from functools import lru_cache
from itertools import combinations
import json
import logging
import math
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

import cull
from cull import ROOT, capture_gap, exact_sets, ordered, stable_id

EDGE_WINDOW = 45
MAX_CANDIDATES = 192
MAX_PER_PHOTO = 4
AI_GROUP = "AI suggestions"
SCENE_GROUP = "Same scene suggestions"
MIN_REGION_SIMILARITY = .75


def shortlist(units, groups):
    grouped = {key for group in groups if len(group["members"]) > 1 for key in group["members"]}
    candidates = [ordered(members)[0] for members in exact_sets(units) if len(members) == 1
                  and members[0]["id"] not in grouped and not members[0]["pairReview"]]
    pairs = []
    for a, b in combinations(candidates, 2):
        left, right = a["files"][0], b["files"][0]
        if left["camera"] and right["camera"] and left["camera"] != right["camera"]:
            continue
        gap = capture_gap(a, b)
        if gap is not None and gap <= EDGE_WINDOW:
            pairs.append((gap, a["id"], b["id"], a["primary"], b["primary"]))
    counts = Counter()
    selected = []
    for _, left, right, a, b in sorted(pairs):
        if counts[left] >= MAX_PER_PHOTO or counts[right] >= MAX_PER_PHOTO:
            continue
        selected.append((left, right, a, b))
        counts.update((left, right))
        if len(selected) == MAX_CANDIDATES:
            break
    return selected


def region_matcher(previews, *, need_crops=True):
    import cv2
    import numpy as np
    from PIL import Image

    detector = cv2.SIFT_create(nfeatures=3500, contrastThreshold=.02)
    matcher = cv2.BFMatcher(cv2.NORM_L2)

    @lru_cache(maxsize=24 if need_crops else 64)
    def features(key):
        with Image.open(previews / f"{key}.jpg") as preview:
            bitmap = preview.convert("RGB")
        gray = bitmap.convert("L")
        if need_crops:
            bitmap.thumbnail((1450, 1450))
        gray.thumbnail((1450, 1450))
        points, descriptors = detector.detectAndCompute(np.asarray(gray), None)
        return (bitmap if need_crops else gray.size), points, descriptors

    def verify(source, target, left, right):
        transform, mask = cv2.findHomography(source, target, cv2.USAC_MAGSAC, 4.0)
        if transform is None or mask is None:
            return None
        keep = mask.ravel().astype(bool)
        if keep.sum() < 25 or keep.mean() < .5:
            return None
        regions = [(bitmap, cv2.convexHull(points[keep])) for bitmap, points in ((left, source), (right, target))]
        coverage = [cv2.contourArea(hull) / math.prod(bitmap.size if need_crops else bitmap) for bitmap, hull in regions]
        if min(coverage) < .04 or max(coverage) < .14:
            return None
        if not need_crops:
            return True
        crops = []
        for bitmap, hull in regions:
            x, y, width, height = cv2.boundingRect(hull)
            crops.append(bitmap.crop((x, y, x + width, y + height)))
        x, y, width, height = cv2.boundingRect(regions[0][1])
        origin = np.float64([[1, 0, -x], [0, 1, -y], [0, 0, 1]])
        try:
            warp = origin @ np.linalg.inv(transform)
        except np.linalg.LinAlgError:
            return crops
        valid = cv2.warpPerspective(np.ones((right.height, right.width), dtype=np.uint8),
                                    warp, (width, height), flags=cv2.INTER_NEAREST)
        if valid.mean() >= .90:
            aligned = cv2.warpPerspective(np.asarray(right), warp, (width, height), borderMode=cv2.BORDER_REPLICATE)
            crops[1] = Image.fromarray(aligned)
        return crops

    def regions_for(a, b):
        left, p, d = features(a)
        right, q, e = features(b)
        if d is None or e is None or min(len(d), len(e)) < 2:
            return None
        mutual = cull.feature_matches(matcher, d, e, .78, mutual=True)
        if len(mutual) < 25:
            return None
        source = np.float32([p[m.queryIdx].pt for m in mutual])
        target = np.float32([q[m.trainIdx].pt for m in mutual])
        try:
            crops = verify(source, target, left, right)
            if crops is not None:
                return crops
            reverse_order = np.argsort([m.trainIdx for m in mutual])
            return verify(target[reverse_order], source[reverse_order], right, left)
        except cv2.error:
            return None

    return regions_for


def model_command(custom):
    configured = custom or os.environ.get("SHUTTERWINN_DINO_MODEL")
    helper = Path(os.environ.get("SHUTTERWINN_PICKER_HELPER", ROOT / "code"))
    runtime = helper / ".venv/bin/python"
    if configured:
        model = Path(configured).expanduser()
    else:
        cached = Path(os.environ.get("HF_HOME", helper / ".venv/huggingface"))
        snapshots = cached / "hub/models--facebook--dinov2-base/snapshots"
        model = next((path for path in sorted(snapshots.glob("*")) if (path / "model.safetensors").is_file()), None)
    if model is None or not model.is_dir():
        raise ValueError("No local DINOv2 model was found. Choose a compatible model folder for the next scan.")
    if not runtime.is_file():
        raise ValueError("The local Python helper for AI review is unavailable.")
    return [str(runtime), "-B", str(ROOT / "culling/cull_embeddings.py"), str(model.resolve())]


def score_regions(command, folder, count, stop, report):
    environment = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    errors = folder / "worker.log"
    scores = folder / "scores.json"
    progress = folder / "model-progress.json"
    report("ai-model", done=0, total=count)
    with errors.open("w") as log, subprocess.Popen(
            [*command, str(folder), str(count)], stdout=log, stderr=log, env=environment) as process:
        deadline = time.monotonic() + 300
        try:
            while process.poll() is None:
                if stop.wait(.2):
                    raise CancelledError()
                if time.monotonic() >= deadline:
                    raise ValueError("The local model timed out. Standard matches are ready.")
                if progress.exists():
                    evaluated = json.loads(progress.read_text()) // 2
                    if evaluated < count:
                        report("ai-model", done=evaluated, total=count)
        finally:
            if process.poll() is None:
                process.kill()
        if process.returncode or not scores.is_file():
            logging.warning("ShutterWinn local AI review exited with code %s", process.returncode)
            raise ValueError("The local model could not run. Check that it is a compatible DINOv2 safetensors model.")
    result = json.loads(scores.read_text())
    if not isinstance(result, list) or len(result) != count or not all(
            type(score) in (int, float) and math.isfinite(score) for score in result):
        raise ValueError("The local model returned invalid similarity scores.")
    report("ai-model", done=count, total=count)
    return result


def ai_groups(edges, kind=AI_GROUP, model="The local AI model"):
    # Begin with the strongest evidence. Require a verified link between all photos in a suggested group.
    clusters = []
    for a, b in sorted(edges, key=lambda edge: (-edges[edge], edge)):
        for key in (a, b):
            if not any(key in group for group in clusters):
                clusters.append({key})
        left = next(group for group in clusters if a in group)
        right = next(group for group in clusters if b in group)
        if left is not right and all(tuple(sorted((x, y))) in edges for x in left for y in right):
            left.update(right)
            clusters.remove(right)
    reason = (f"{model} and overlapping image features suggest the same scene."
              if kind == AI_GROUP else "Overlapping image features suggest the same scene across changes in zoom or framing.")
    return [{"id": stable_id(kind, *sorted(members)), "type": kind, "members": sorted(members), "reason": reason}
            for members in clusters if len(members) > 1]


def edge_review(batch, units, groups, cfg, stop, report, *, use_model=True):
    provider = cfg.get("aiProvider", "local") if use_model else "local"
    cloud = provider != "local"
    name = "The local AI model"
    if cloud:
        import vision_review
        name = vision_review.PROVIDERS[provider]
    candidates = shortlist(units, groups)
    if not candidates:
        return groups, {"status": "complete", "provider": provider, "checked": 0, "groups": 0}
    try:
        command = model_command(cfg.get("aiModel")) if use_model and not cloud else None
        regions = region_matcher(batch / "previews", need_crops=use_model)
        with TemporaryDirectory(prefix=".ai-review-", dir=batch) as temporary:
            folder = Path(temporary)
            qualified = []
            report("ai-screen", done=0, total=len(candidates))
            for done, (left, right, a, b) in enumerate(candidates, 1):
                if stop is not None and stop.is_set():
                    raise CancelledError()
                crops = regions(a, b)
                if crops:
                    if use_model:
                        offset = len(qualified) * 2
                        for index, crop in enumerate(crops, offset):
                            crop.save(folder / f"{index}.jpg", "JPEG", quality=90)
                    qualified.append(tuple(sorted((left, right))))
                report("ai-screen", done=done, total=len(candidates))
            if cloud and qualified:
                key = cfg.get("aiKey") or vision_review.take(batch)
                scores = vision_review.score(provider, key, folder, len(qualified), stop, report)
            elif qualified and use_model:
                scores = score_regions(command, folder, len(qualified), stop, report)
            else:
                scores = [1] * len(qualified)
        matches = ai_groups({edge: score for edge, score in zip(qualified, scores) if score >= MIN_REGION_SIMILARITY},
                            AI_GROUP if use_model else SCENE_GROUP, name)
    except (ImportError, OSError, RuntimeError, ValueError) as exc:
        message = str(exc) if isinstance(exc, ValueError) else "The same-scene check is unavailable. Standard matches are ready."
        return groups, {"status": "unavailable", "message": message}
    suggested = {key for group in matches for key in group["members"]}
    remaining = [group for group in groups if group["type"] != "Ungrouped" or group["members"][0] not in suggested]
    status = {"status": "complete", "provider": provider, "checked": len(scores), "groups": len(matches)}
    if cloud:
        status["message"] = (f"{name} checked {len(scores)} of {len(qualified)} eligible pairs. "
                             f"{len(matches)} groups suggested.")
    return remaining + matches, status
