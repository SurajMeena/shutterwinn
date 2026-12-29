"""Similarity preferences, saved-batch previews and manual grouping corrections."""
from itertools import combinations
from secrets import token_urlsafe
from threading import Event

import cull
import vision_review

PRESETS = {"near-identical", "similar-shots", "same-scene"}
DEFAULT = "similar-shots"
MANUAL = "Grouped by you"


def preset(value):
    if not isinstance(value, str) or value not in PRESETS:
        raise ValueError("Choose a similarity preset.")
    return value


def settings():
    return cull.read(cull.WORK / "similarity-settings.json", {"preset": DEFAULT, "aiReview": False, "together": []})


def save_settings(body):
    with cull.LOCK:
        result = {**settings(), "preset": preset(body.get("preset")), "aiReview": body.get("aiReview") is True}
        cull.WORK.mkdir(mode=0o700, parents=True, exist_ok=True)
        cull.write(cull.WORK / "similarity-settings.json", result)
    return result


def options(body):
    defaults = settings()
    return {**vision_review.credentials(body), "similarity": preset(body.get("similarity", defaults["preset"])),
            "aiReview": body.get("aiReview", defaults.get("aiReview")) is True,
            "initialTogether": defaults.get("together", []), "keeperRanking": defaults.get("keeperRanking")}


def make_group(kind, members, reason):
    return {"type": kind, "members": list(members), "reason": reason,
            "id": cull.stable_id(kind, *sorted(members))}


def effective_groups(base, decisions):
    grouping = decisions.get("grouping", {})
    groups = grouping.get("groups", base.get("groups", []))
    together = grouping.get("together", base.get("initialTogether", []))
    separate = {frozenset(pair) for pair in grouping.get("separate", [])}
    keys = {unit["id"] for unit in base["units"]}
    together = [[key for key in cluster if key in keys] for cluster in together]
    together = [cluster for cluster in together if len(cluster) > 1]
    manual = {key for cluster in together for key in cluster}
    result = []
    ungrouped = {}
    for group in groups:
        removed = set(decisions.get("splits", {}).get(group["id"], []))
        members = [key for key in group["members"] if key not in removed]
        if group["type"] == "Ungrouped":
            ungrouped.update((key, group["reason"]) for key in members)
            continue
        if len(group["members"]) == 1 or group["type"] == "User-supplied sets":
            if members:
                result.append({**group, "members": members})
            for key in removed:
                ungrouped[key] = "Removed from a group during review."
            continue
        members = [key for key in members if key not in manual]
        clusters = []
        for key in members:
            cluster = next((c for c in clusters if all(frozenset((key, other)) not in separate for other in c)), None)
            if cluster is None:
                clusters.append([key])
            else:
                cluster.append(key)
        for cluster in clusters:
            if len(cluster) == 1:
                ungrouped[cluster[0]] = "This photo is outside a matching group."
            elif cluster == group["members"]:
                result.append(group)
            else:
                result.append({**group, **make_group(group["type"], cluster, group["reason"])})
        for key in removed:
            ungrouped[key] = "Removed from a group during review."
    result.extend(make_group(MANUAL, cluster, "You grouped these photos together.") for cluster in together)
    visible = {key for group in result for key in group["members"]}
    result.extend(make_group("Ungrouped", [key], reason) for key, reason in ungrouped.items() if key not in visible)
    return result


def manual_change(batch, body):
    with cull.LOCK:
        current = checked_review(batch, body)
        base = cull.read(batch / "manifest.json")
        decisions = current["decisions"]
        selected = body.get("photos")
        known = {unit["id"] for unit in base["units"]}
        verb = body.get("action")
        if (verb not in {"together", "separate", "remove"} or not isinstance(selected, list) or
                not all(isinstance(key, str) and key in known for key in selected) or
                not 2 <= len(selected) <= 32 or len(set(selected)) != len(selected)):
            raise ValueError("Choose two to 32 different photos from this batch.")
        keys = set(selected)
        grouping = decisions.get("grouping", {})
        together = grouping.get("together", base.get("initialTogether", []))
        separate = {tuple(pair) for pair in grouping.get("separate", [])}
        pairs = (set(combinations(sorted(keys), 2)) if verb != "remove" else
                 {tuple(sorted((selected[0], other))) for other in selected[1:]})
        if verb == "together":
            together = [[key for key in cluster if key not in keys] for cluster in together] + [selected]
            separate -= pairs
        else:
            revised = []
            for cluster in together:
                selected_here = [key for key in cluster if key in keys]
                if verb == "remove":
                    revised.append([key for key in cluster if key != selected[0] or not keys.intersection(cluster) - {key}])
                elif len(selected_here) > 1:
                    revised.append([key for key in cluster if key not in keys or key == selected_here[0]])
                else:
                    revised.append(cluster)
            together = revised
            separate |= pairs
        next_grouping = {**grouping, "together": [cluster for cluster in together if len(cluster) > 1],
                         "separate": sorted(separate)}
        persist(batch, decisions, next_grouping)
        return cull.state(batch)


def checked_review(batch, body):
    current = cull.state(batch)
    if not current.get("manifest"):
        raise ValueError("Wait for the batch to finish.")
    if current["decisions"]["version"] != body.get("version"):
        raise ValueError("The review changed. Reload the batch and try again.")
    return current


def persist(batch, decisions, grouping):
    cull.write(batch / "decisions.json", {**decisions, "grouping": grouping, "version": decisions["version"] + 1})


def group_changes(before, after, units):
    def catalog(groups):
        return {tuple(sorted(g["members"])): g for g in groups if len(g["members"]) > 1}

    old, new = catalog(before), catalog(after)
    names = {unit["id"]: unit["files"][0]["name"] for unit in units}

    def differences(left, right):
        return [{"type": group["type"], "files": [names[key] for key in group["members"]]}
                for key, group in left.items()
                if key not in right or group["type"] != right[key]["type"]]

    return {"added": differences(new, old), "removed": differences(old, new)}


def preview(batch, body):
    selected = preset(body.get("preset"))
    current = checked_review(batch, body)
    base = cull.read(batch / "manifest.json")
    cfg = cull.read(batch / "source.json")
    # Preview always uses the current explicit choice, even on a previous cloud batch.
    cfg.pop("aiProvider", None)
    cfg.update(vision_review.credentials(body))
    if cfg.get("rankOnly"):
        raise ValueError("Similarity presets are available for matching batches.")
    # An existing approval remains based on its current keeper decisions until Apply.
    groups = cull.grouped(base["units"], False, batch / "previews", similarity=selected)
    ai_status = None
    if selected == "same-scene" or (selected == "similar-shots" and body.get("aiReview") is True):
        from cull_edge_review import edge_review
        groups, ai_status = edge_review(batch, base["units"], groups, cfg, Event(), lambda *args, **kwargs: None,
                                         use_model=body.get("aiReview") is True)
    cull.rank_keepers(base["units"], groups, base.get("localFaceAnalysis"), lambda *args, **kwargs: None,
                      profile=cfg.get("keeperRanking"))
    with cull.LOCK:
        checked_review(batch, body)
        decisions = current["decisions"]
        grouping = {**decisions.get("grouping", {}), "groups": groups, "preset": selected, "aiReview": ai_status if body.get("aiReview") is True else None}
        revised = effective_groups(base, {**decisions, "grouping": grouping})
        token = token_urlsafe(24)
        cull.write(batch / "similarity-preview.json", {"token": token, "version": decisions["version"], "grouping": grouping})
        return {"token": token, **group_changes(current["manifest"]["groups"], revised, base["units"]),
                "warning": (ai_status or {}).get("message")}


def apply_preview(batch, body):
    with cull.LOCK:
        current = checked_review(batch, body)
        saved = cull.read(batch / "similarity-preview.json", {})
        if not saved or saved["token"] != body.get("token") or saved["version"] != body["version"]:
            raise ValueError("Preview the similarity changes again before applying.")
        persist(batch, current["decisions"], saved["grouping"])
        (batch / "similarity-preview.json").unlink(missing_ok=True)
        return cull.state(batch)
