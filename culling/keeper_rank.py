"""Multi-signal quality and conservative portrait keeper ranking."""
from math import isfinite, log1p

PROFILE = "portrait-detail-v1"
QUALITY_PROFILE = "quality-v2"


def valid_number(value):
    return type(value) in (int, float) and isfinite(value)


def _laplacian_var_pil(gray_image):
    from PIL import ImageFilter, ImageStat

    edges = gray_image.filter(ImageFilter.FIND_EDGES)
    if min(edges.size) <= 2:
        return 0.0
    cropped = edges.crop((1, 1, edges.width - 1, edges.height - 1))
    return float(ImageStat.Stat(cropped).var[0])


def compute_quality(image):
    """Measure center-weighted sharpness, noise floor, clipping, and contrast on a PIL RGB image."""
    gray_img = image.convert("L")
    gray_img.thumbnail((960, 960))
    width, height = gray_img.size
    histogram = gray_img.histogram()
    total = max(1, width * height)
    shadow_clip = sum(histogram[:4]) / total
    highlight_clip = sum(histogram[-4:]) / total
    mean_luma = sum(value * count for value, count in enumerate(histogram)) / total

    def percentile(fraction):
        target = fraction * total
        running = 0
        for value, count in enumerate(histogram):
            running += count
            if running >= target:
                return value
        return 255

    dynamic_range = float(percentile(0.95) - percentile(0.05))
    try:
        import cv2
        import numpy as np

        gray = np.asarray(gray_img, dtype=np.float32)
        if min(width, height) > 6:
            inner = gray[1:-1, 1:-1]
            ih, iw = inner.shape
            ys = [0, ih // 3, (2 * ih) // 3, ih]
            xs = [0, iw // 3, (2 * iw) // 3, iw]
            weights = ((0.6, 1.2, 0.6), (1.2, 2.5, 1.2), (0.6, 1.2, 0.6))
            weighted_sum = 0.0
            weight_total = 0.0
            center_sharpness = 0.0
            for gy in range(3):
                for gx in range(3):
                    cell = inner[ys[gy]:ys[gy + 1], xs[gx]:xs[gx + 1]]
                    if min(cell.shape) < 2:
                        continue
                    score = float(np.var(cv2.Laplacian(cell, cv2.CV_32F), dtype=np.float64))
                    if gy == 1 and gx == 1:
                        center_sharpness = score
                    w = weights[gy][gx]
                    weighted_sum += w * score
                    weight_total += w
            sharpness = weighted_sum / weight_total if weight_total else 0.0

            smooth = cv2.GaussianBlur(gray, (3, 3), 0)
            diff = np.abs(gray - smooth)
            gx_img = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
            gy_img = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
            grad = np.hypot(gx_img, gy_img)
            threshold = float(np.percentile(grad, 30))
            calm = diff[grad <= threshold]
            noise = float(np.median(calm)) if calm.size else 0.0
        else:
            sharpness = center_sharpness = 0.0
            noise = 0.0
    except ImportError:
        from PIL import ImageFilter, ImageStat

        sharpness = _laplacian_var_pil(gray_img)
        if min(width, height) > 6:
            cx0, cx1 = width // 3, (2 * width) // 3
            cy0, cy1 = height // 3, (2 * height) // 3
            center_sharpness = _laplacian_var_pil(gray_img.crop((cx0, cy0, cx1, cy1)))
        else:
            center_sharpness = sharpness
        # Coarse fallback without numpy/cv2: median residual isn't available.
        blurred = gray_img.filter(ImageFilter.BoxBlur(1))
        noise = 0.0 if blurred.size == (0, 0) else max(0.0, ImageStat.Stat(gray_img).stddev[0] - ImageStat.Stat(blurred).stddev[0])

    return {
        "version": 2,
        "sharpness": round(sharpness, 2),
        "sharpnessCenter": round(center_sharpness, 2),
        "noise": round(noise, 3),
        "shadowClip": round(shadow_clip, 4),
        "highlightClip": round(highlight_clip, 4),
        "meanLuma": round(mean_luma, 1),
        "dynamicRange": round(dynamic_range, 1),
    }


def _valid_quality(file):
    q = file.get("quality")
    return isinstance(q, dict) and q.get("version", 0) >= 2 and all(
        valid_number(q.get(k)) for k in ("sharpness", "sharpnessCenter", "noise", "shadowClip", "highlightClip", "dynamicRange")
    ) and isinstance(file.get("size"), list) and len(file["size"]) == 2 and all(
        valid_number(v) and v > 0 for v in file["size"]
    )


def _quality_score(file):
    q = file["quality"]
    noise_factor = 1.0 + 0.5 * max(0.0, q["noise"] - 1.0) ** 2
    eff_sharp = q["sharpness"] / noise_factor
    eff_center = q["sharpnessCenter"] / noise_factor
    sharp_score = log1p(0.55 * eff_center + 0.45 * eff_sharp)
    megapixels = (file["size"][0] * file["size"][1]) / 1_000_000.0
    res_score = log1p(megapixels)
    clip_penalty = min(
        1.0,
        2.5 * max(0.0, q["highlightClip"] - 0.01) + 1.5 * max(0.0, q["shadowClip"] - 0.03),
    )
    exposure_score = -clip_penalty + 0.002 * min(200.0, q["dynamicRange"])
    noise_score = -max(0.0, q["noise"] - 0.8)
    return 0.45 * sharp_score + 0.22 * res_score + 0.20 * exposure_score + 0.13 * noise_score


def _pct_text(fraction):
    return f"{fraction * 100:.1f}%"


def _mp_text(pixels):
    return f"{pixels / 1_000_000:.1f}".rstrip("0").rstrip(".")


def compare_quality_pair(winner, other):
    """Return margin and concrete reasons comparing winner vs other."""
    wq, oq = winner["quality"], other["quality"]
    delta = _quality_score(winner) - _quality_score(other)
    margin = "tied" if abs(delta) < 0.01 else ("slight" if abs(delta) < 0.06 else "clear")
    reasons = []

    # Noise-adjusted sharpness comparison.
    wnf = 1.0 + 0.5 * max(0.0, wq["noise"] - 1.0) ** 2
    onf = 1.0 + 0.5 * max(0.0, oq["noise"] - 1.0) ** 2
    w_center, o_center = wq["sharpnessCenter"] / wnf, oq["sharpnessCenter"] / onf
    w_all, o_all = wq["sharpness"] / wnf, oq["sharpness"] / onf
    center_ratio = (w_center - o_center) / max(o_center, 1e-6) if o_center > 0 else (1.0 if w_center > 0 else 0.0)
    all_ratio = (w_all - o_all) / max(o_all, 1e-6) if o_all > 0 else (1.0 if w_all > 0 else 0.0)
    use_center = abs(center_ratio) >= abs(all_ratio) and abs(center_ratio) >= 0.05
    ratio = center_ratio if use_center else all_ratio
    label = "center detail" if use_center else "overall sharpness"
    if ratio >= 0.05:
        pct = min(999, round(ratio * 100))
        reasons.append({"key": "sharpness", "better": True, "weight": min(1.0, ratio),
                        "summary": f"{pct}% sharper {label}"})
    elif ratio <= -0.05:
        pct = min(99, round(-ratio * 100))
        reasons.append({"key": "sharpness", "better": False, "weight": min(1.0, -ratio),
                        "summary": f"{pct}% softer {label}"})

    # Highlight and shadow clipping.
    hi_diff = oq["highlightClip"] - wq["highlightClip"]
    if hi_diff >= 0.015:
        reasons.append({"key": "clipping", "better": True, "weight": hi_diff * 4.0,
                        "summary": f"less highlight clipping ({_pct_text(wq['highlightClip'])} vs {_pct_text(oq['highlightClip'])})"})
    elif hi_diff <= -0.015:
        reasons.append({"key": "clipping", "better": False, "weight": -hi_diff * 4.0,
                        "summary": f"more highlight clipping ({_pct_text(wq['highlightClip'])} vs {_pct_text(oq['highlightClip'])})"})
    sh_diff = oq["shadowClip"] - wq["shadowClip"]
    if sh_diff >= 0.03:
        reasons.append({"key": "clipping", "better": True, "weight": sh_diff * 2.5,
                        "summary": f"less shadow clipping ({_pct_text(wq['shadowClip'])} vs {_pct_text(oq['shadowClip'])})"})
    elif sh_diff <= -0.03:
        reasons.append({"key": "clipping", "better": False, "weight": -sh_diff * 2.5,
                        "summary": f"more shadow clipping ({_pct_text(wq['shadowClip'])} vs {_pct_text(oq['shadowClip'])})"})

    # Resolution difference.
    w_px = winner["size"][0] * winner["size"][1]
    o_px = other["size"][0] * other["size"][1]
    if o_px > 0:
        px_ratio = (w_px - o_px) / o_px
        if px_ratio >= 0.15:
            reasons.append({"key": "resolution", "better": True, "weight": min(1.0, px_ratio * 0.5),
                            "summary": f"higher resolution ({_mp_text(w_px)} vs {_mp_text(o_px)} MP)"})
        elif px_ratio <= -0.15:
            reasons.append({"key": "resolution", "better": False, "weight": min(1.0, -px_ratio * 0.5),
                            "summary": f"lower resolution ({_mp_text(w_px)} vs {_mp_text(o_px)} MP)"})

    # Flat-region noise difference.
    noise_diff = oq["noise"] - wq["noise"]
    if max(wq["noise"], oq["noise"]) >= 1.2 and abs(noise_diff) >= 0.5:
        if noise_diff > 0:
            reasons.append({"key": "noise", "better": True, "weight": noise_diff * 0.25,
                            "summary": f"cleaner, less noise ({wq['noise']:.1f} vs {oq['noise']:.1f})"})
        else:
            reasons.append({"key": "noise", "better": False, "weight": -noise_diff * 0.25,
                            "summary": f"noisier ({wq['noise']:.1f} vs {oq['noise']:.1f})"})

    # Contrast range if clipping didn't already explain exposure.
    if not any(r["key"] == "clipping" for r in reasons):
        dr_diff = wq["dynamicRange"] - oq["dynamicRange"]
        if dr_diff >= 20:
            reasons.append({"key": "exposure", "better": True, "weight": dr_diff * 0.005,
                            "summary": "stronger contrast range"})
        elif dr_diff <= -20:
            reasons.append({"key": "exposure", "better": False, "weight": -dr_diff * 0.005,
                            "summary": "flatter contrast"})

    reasons.sort(key=lambda item: (not item["better"], -item["weight"]))
    return margin, [{"key": r["key"], "better": r["better"], "summary": r["summary"]} for r in reasons]


def quality_rank(members):
    """Rank a group using multi-signal image quality and return structured evidence."""
    if len(members) < 2 or not all(_valid_quality(unit["files"][0]) for unit in members):
        return None, None
    ranked = sorted(
        members,
        key=lambda u: (-_quality_score(u["files"][0]), -(u["files"][0]["size"][0] * u["files"][0]["size"][1]),
                       -u["files"][0].get("focus", 0), u["id"]),
    )
    winner, runner_up = ranked[0], ranked[1]
    margin, reasons = compare_quality_pair(winner["files"][0], runner_up["files"][0])
    return ranked, {
        "ranking": QUALITY_PROFILE,
        "winner": winner["id"],
        "relativeTo": runner_up["id"],
        "margin": margin,
        "reasons": reasons,
    }


def edge_clearance(regions):
    margins = []
    for region in regions:
        x, y, right, bottom = region["box"]
        span = max(.001, right - x, bottom - y)
        margins.append(min(x, y, 1 - right, 1 - bottom) / span)
    return min(.5, max(0, min(margins))) * 2


def portrait_rank(members):
    """Promote a portrait only when reliable local evidence beats the original first pick."""
    files = [unit["files"][0] for unit in members]
    if len(files) < 2:
        return members, None
    metrics = [file.get("facet", {}) for file in files]
    reference = metrics[0]
    count = reference.get("faces")
    if not count or not all(
        measure.get("faces") == count and len(file.get("faces", [])) == count
        and valid_number(measure.get("eye_sharpness")) and valid_number(file.get("focus"))
        for file, measure in zip(files, metrics)
    ):
        return members, None

    original = log1p(files[0]["focus"])
    clearance = edge_clearance(files[0]["faces"])
    best = original
    winner = 0
    evidence = []
    for index, (file, measure) in enumerate(zip(files[1:], metrics[1:]), start=1):
        score = log1p(file["focus"])
        signals = []
        gain = measure["eye_sharpness"] - reference["eye_sharpness"]
        eye_scores_known = all(
            type(item.get("blink")) is bool and valid_number(item.get("eyes_open")) for item in (reference, measure)
        )
        if eye_scores_known:
            openness = measure["eyes_open"] - reference["eyes_open"]
            if (measure["blink"] and not reference["blink"]) or openness < -1.5:
                continue
            if reference["blink"] and not measure["blink"] and openness >= 1.5 and gain >= .5:
                score += .22
                signals.extend(("openEyes", "faceDetail"))
        if gain >= 2:
            score += .15
            if "faceDetail" not in signals:
                signals.append("faceDetail")
        if edge_clearance(file["faces"]) - clearance >= .35 and gain >= -1:
            score += .08
            signals.append("framing")
        if signals and score > best:
            best = score
            winner = index
            evidence = signals
    if winner == 0:
        return members, None
    promoted = members[winner]
    return [promoted, *members[:winner], *members[winner + 1:]], {
        "winner": promoted["id"], "relativeTo": members[0]["id"], "signals": evidence,
    }
