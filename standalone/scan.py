import json
from pathlib import Path
import cull
import cv2
import numpy as np
from PIL import Image
from cull_edge_review import edge_review

original_matches = cull.feature_matches


def accelerated_matches(matcher, left, right, ratio, mutual=False):
    # SIFT emits byte-valued float32 bins. The largest possible squared
    # distance (128 * 255**2) is exactly representable even in float32.
    if sift_match and left.dtype == right.dtype == np.float32 and left.shape[1] == right.shape[1] == 128:
        a, b = left.astype(np.uint8), right.astype(np.uint8)
        if np.array_equal(a, left) and np.array_equal(b, right):
            pairs = iter(sift_match(a, b, ratio, mutual).to_py().tolist())
            return [cv2.DMatch(i, j, 0.0) for i, j in zip(pairs, pairs)]
    return original_matches(matcher, left, right, ratio, mutual)


cull.feature_matches = accelerated_matches
original_decode = cull.decode


def decode(path):
    pixels = Path('pixels')
    if not pixels.exists():
        return original_decode(path)
    with Image.open(path) as source:
        exif = cull.exif_signature(source.getexif())
    image = Image.frombytes('RGB', (pixel_width, pixel_height), pixels.read_bytes(), 'raw', 'RGBX')
    return image, list(image.size), exif, 'Decoded image'


cull.decode = decode

batch = Path('review')
for folder in ('files', 'previews'):
    (batch / folder).mkdir(parents=True)
records, skipped = [], []


def inspect_one(index, name):
    path = Path(str(index)) / Path(name).name
    path.parent.mkdir()
    Path('input').rename(path)
    try:
        item = cull.inspect(batch, path, json.loads(metadata))
        item['index'] = index
        records.append(item)
    except (OSError, ValueError, RuntimeError) as error:
        skipped.append(dict(name=name, reason=str(error)))
    finally:
        path.unlink()
        Path('pixels').unlink(missing_ok=True)


def finish(preset, rank_only):
    if not records:
        raise ValueError('No supported photos could be decoded.')
    units = cull.review_units(records, skipped)
    def report(stage, done=0, total=0, **kwargs):
        if stage in ('compare', 'ai-screen') and total:
            report_step(stage, done, total)

    groups = cull.grouped(units, rank_only, batch / 'previews', report=report, similarity=preset)
    if preset == 'same-scene' and not rank_only:
        groups, status = edge_review(batch, units, groups, {}, None, report, use_model=False)
        if status['status'] == 'unavailable':
            raise ValueError(status['message'])
    cull.rank_keepers(units, groups, False, report)
    return json.dumps(dict(units=units, groups=groups, skipped=skipped, fileCount=len(records),
                           source='browser', similarity=preset, localFaceAnalysis=False))
