"""Run selected Facet analyzers in Facet's own Python environment."""
import json
import logging
import os
import sys
import time
from pathlib import Path
from statistics import mean


def measure(image, face_analyzer, technical, composition, cache_type):
    import cv2

    def detail(box):
        x, y, right, bottom = box
        crop = image[y:bottom, x:right]
        if min(crop.shape[:2]) < 24:
            return None
        gray = cv2.cvtColor(cv2.resize(crop, (96, 96), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        return round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 2)

    height, width = image.shape[:2]
    cache = cache_type(image)
    faces = face_analyzer.analyze_faces(image)
    details = faces["face_details"]
    eyes = [face["eyes_open_score"] for face in details if face["eyes_open_score"] is not None]
    smiles = [face["smile_score"] for face in details if face["smile_score"] is not None]
    # Only compare eye and expression signals when every detected face could be measured.
    blink = faces["is_blink"] if faces["face_count"] else None
    return {
        "sharpness": technical.get_sharpness_data(image, cache=cache)["normalized"],
        "exposure": technical.get_histogram_data(image, cache=cache)["exposure_score"],
        "composition": composition.get_placement_data(
            faces["bbox"], width, height, img_cv=image
        )["score"],
        "faces": faces["face_count"],
        "face_regions": [{
            "box": [round(value / scale, 5) for value, scale in zip(face["bbox"], (width, height, width, height))],
            "eyes_open": face["eyes_open_score"],
            "smile": face["smile_score"],
            "detail": detail(face["bbox"]),
        } for face in details],
        "blink": bool(blink) if blink is not None else None,
        "eye_sharpness": faces["eye_sharpness"] if faces["face_count"] else None,
        "eyes_open": min(eyes) if eyes and len(eyes) == len(details) else None,
        "smile": mean(smiles) if smiles and len(smiles) == len(details) else None,
    }


def main():
    checkout, input_path, output_path, *progress_paths = map(Path, sys.argv[1:])
    progress = progress_paths[0] if progress_paths else None

    def report(done, total):
        if progress is not None:
            temporary = progress.with_suffix(".tmp")
            temporary.write_text(json.dumps({"done": done, "total": total, "phase": "scoring"}))
            temporary.replace(progress)

    sys.path.insert(0, str(checkout))
    import cv2
    from analyzers import CompositionAnalyzer, ImageCache, TechnicalAnalyzer
    from analyzers.face_permissive import PermissiveFaceAnalyzer

    logging.basicConfig(level=logging.INFO, format="%(message)s")
    cv2.setNumThreads(max(1, int(os.environ.get("SHUTTERWINN_FACE_THREADS", "2"))))
    analyzer = PermissiveFaceAnalyzer(enable_ofiq=False, blink_pose_gate_deg=35)
    if not analyzer.ensure_models():
        raise SystemExit("Facet face models could not be loaded.")
    scores = {}
    photos = json.loads(input_path.read_text())
    total = len(photos)
    report(0, total)
    last_update = time.monotonic()
    for done, (photo_id, path) in enumerate(photos.items(), 1):
        # The sorter already wrote oriented, bounded-size JPEG previews.
        image = cv2.imread(path)
        if image is not None:
            scores[photo_id] = measure(image, analyzer, TechnicalAnalyzer, CompositionAnalyzer, ImageCache)
        now = time.monotonic()
        if progress is not None and (done == total or now - last_update >= .2):
            report(done, total)
            last_update = now
    output_path.write_text(json.dumps(scores, allow_nan=False))


if __name__ == "__main__":
    main()
