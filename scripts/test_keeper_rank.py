"""Unit tests for multi-signal quality ranking and portrait ranking."""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "culling"))
from keeper_rank import QUALITY_PROFILE, compute_quality, portrait_rank, quality_rank


def make_scene(size=(800, 600)):
    image = Image.new("RGB", size, (40, 48, 56))
    draw = ImageDraw.Draw(image)
    for step in range(40, size[0] - 40, 28):
        draw.line((step, 60, step, size[1] - 60), fill=(210, 215, 220), width=3)
    for step in range(60, size[1] - 60, 28):
        draw.line((40, step, size[0] - 40, step), fill=(180, 190, 200), width=2)
    draw.rectangle((260, 180, 540, 420), outline=(250, 250, 250), width=4)
    return image


def unit(uid, image, size=None, **extra):
    return {
        "id": uid,
        "files": [{
            "id": uid,
            "name": f"{uid}.jpg",
            "size": list(size or image.size),
            "focus": 10.0,
            "quality": compute_quality(image),
            **extra,
        }],
    }


def test_sharp_beats_blur():
    sharp = make_scene()
    blurry = sharp.filter(ImageFilter.GaussianBlur(3.5))
    ranked, evidence = quality_rank([unit("blur", blurry), unit("sharp", sharp)])
    assert ranked[0]["id"] == "sharp"
    assert evidence["ranking"] == QUALITY_PROFILE
    assert evidence["margin"] == "clear"
    assert any(r["key"] == "sharpness" and r["better"] for r in evidence["reasons"])


def test_clean_beats_noisy_blur():
    rng = np.random.default_rng(7)
    base = make_scene()
    blurry = np.asarray(base.filter(ImageFilter.GaussianBlur(2.5)), dtype=np.float32)
    noisy = Image.fromarray(np.clip(blurry + rng.normal(0, 18, blurry.shape), 0, 255).astype(np.uint8))
    ranked, evidence = quality_rank([unit("noisy", noisy), unit("clean", base)])
    assert ranked[0]["id"] == "clean"
    assert any(r["key"] == "noise" and r["better"] for r in evidence["reasons"])


def test_full_res_beats_downscaled():
    img = make_scene()
    ranked, evidence = quality_rank([unit("small", img, size=(1200, 900)), unit("full", img, size=(4000, 3000))])
    assert ranked[0]["id"] == "full"
    assert any(r["key"] == "resolution" and r["better"] for r in evidence["reasons"])


def test_balanced_exposure_beats_blown_highlights():
    base = make_scene()
    arr = np.asarray(base, dtype=np.float32)
    blown = Image.fromarray(np.clip(arr + 120, 0, 255).astype(np.uint8))
    ranked, evidence = quality_rank([unit("blown", blown), unit("good", base)])
    assert ranked[0]["id"] == "good"
    assert any(r["key"] == "clipping" and r["better"] for r in evidence["reasons"])


def test_identical_scores_report_tied():
    img = make_scene()
    ranked, evidence = quality_rank([unit("a", img), unit("b", img)])
    assert evidence["margin"] == "tied"
    assert evidence["reasons"] == []
    assert [u["id"] for u in ranked] == ["a", "b"]


def test_portrait_rank_still_promotes_open_eyes():
    img = make_scene()
    blink = unit("blink", img, facet={"faces": 1, "eye_sharpness": 5.0, "eyes_open": 0.2, "blink": True},
                 faces=[{"box": [0.3, 0.3, 0.6, 0.6]}])
    awake = unit("awake", img, facet={"faces": 1, "eye_sharpness": 6.5, "eyes_open": 2.4, "blink": False},
                 faces=[{"box": [0.3, 0.3, 0.6, 0.6]}])
    ranked, evidence = portrait_rank([blink, awake])
    assert ranked[0]["id"] == "awake"
    assert "openEyes" in evidence["signals"]


def test_person_matches():
    from cull import match_indices
    a, b = np.eye(2)
    assert match_indices([a, b], {0: b, 1: a}) == [1, 0]
    assert match_indices([a], {0: b}) == []
    assert match_indices([a], {0: a, 1: a}) == []
    assert match_indices([a, b], {0: a}) == []
    assert match_indices([a, b], {0: (a + b) / np.sqrt(2)}) == []


if __name__ == "__main__":
    test_person_matches()
    test_sharp_beats_blur()
    test_clean_beats_noisy_blur()
    test_full_res_beats_downscaled()
    test_balanced_exposure_beats_blown_highlights()
    test_identical_scores_report_tied()
    test_portrait_rank_still_promotes_open_eyes()
    print("All keeper_rank tests passed")
