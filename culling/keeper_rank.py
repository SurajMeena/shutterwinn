"""Conservative portrait adjustments to the original keeper ranking."""
from math import isfinite, log1p

PROFILE = "portrait-detail-v1"


def valid_number(value):
    return type(value) in (int, float) and isfinite(value)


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
