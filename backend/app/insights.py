"""Structured, explainable insights for one saved analysis.

Everything here is derived from numbers already measured by the rule-based pipeline plus the saved class
overlay. Nothing is predicted and no model confidence is invented; every label states the rule behind it.
"""
from datetime import date
import io
from pathlib import Path

import numpy as np
from PIL import Image

from . import analysis as an
from . import providers

# overlay.png colours -> class ids (see analysis.COLORS)
_RGB = {k: v[:3] for k, v in an.COLORS.items()}
CLASS_KEYS = {"stable": 2, "loss": 3, "uncertain": 4, "fire": 5}
RISK_ORDER = ["None", "Low", "Moderate", "High", "Severe"]


def load_cls(src):
    """Rebuild the class map from the saved overlay PNG (bytes or a file path). None if there is no overlay."""
    if src is None:
        return None
    if not isinstance(src, (bytes, bytearray)):
        p = Path(src)
        if not p.exists():
            return None
        src = p.read_bytes()
    rgba = np.asarray(Image.open(io.BytesIO(src)).convert("RGBA"))
    cls = np.zeros(rgba.shape[:2], np.uint8)
    visible = rgba[..., 3] > 0
    for k, rgb in _RGB.items():
        cls[visible & (rgba[..., :3] == np.array(rgb, np.uint8)).all(-1)] = k
    return cls


def filtered_overlay_png(src, show):
    cls = load_cls(src)
    if cls is None:
        return None
    keep = [CLASS_KEYS[s] for s in show if s in CLASS_KEYS]
    return an.overlay_png(np.where(np.isin(cls, keep), cls, 0).astype(np.uint8))


def season_gap_days(d1: date, d2: date):
    g = abs(d1.timetuple().tm_yday - d2.timetuple().tm_yday)
    return min(g, 365 - g)


def _risk(loss_ha, pct, fire_ha, sev):
    if loss_ha <= 0 and fire_ha <= 0:
        return 0, "No suspected loss or fire scar was detected."
    by_abs = 0 if loss_ha <= 0 else 1 + (loss_ha >= sev["medium"]) + (loss_ha >= sev["high"]) + (loss_ha >= sev["critical"])
    by_pct = 0 if loss_ha <= 0 else 1 + (pct >= 0.5) + (pct >= 2) + (pct >= 5)
    score = max(by_abs, by_pct)
    if fire_ha > 0 and score < 4:
        score = max(score, 2)
    basis = (f"Highest of: area band ({loss_ha:.1f} ha against {sev['medium']:g} / {sev['high']:g} / {sev['critical']:g} ha limits) "
             f"and share of forest ({pct:.2f}% against 0.5 / 2 / 5% limits)")
    return score, basis + (", raised to at least Moderate because a probable fire scar was found." if fire_ha > 0 and score == 2 and max(by_abs, by_pct) < 2 else ".")


def build(r, cls, sev, history, monitored):
    """r: DeforestationAnalysis row. cls: class map or None. history: same-area analyses, oldest first."""
    total_ha = an.bbox_area_ha(r.bbox)
    days = (r.after_date - r.before_date).days
    years = days / 365.25
    stable_ha = max(0.0, r.forest_area_ha - r.loss_ha - r.uncertain_ha - r.fire_ha)
    spots, patches = an.hotspots(cls, r.bbox) if cls is not None else ([], {"count": 0, "largest_ha": 0, "mean_ha": 0, "top_share_pct": 0})
    res = None if r.is_demo else providers.grid_size(r.bbox)[2]
    forest_share = 100 * r.forest_area_ha / total_ha if total_ha else 0
    place = r.place_name or "the selected area"

    # ---- reliability checks (heuristics, labelled as such in the UI)
    checks = []
    v = r.valid_pixel_pct
    checks.append({"label": "Cloud-free coverage", "status": "ok" if v >= 85 else "warn" if v >= 60 else "bad",
                   "detail": f"{v:.0f}% of pixels usable in both images" + ("" if v >= 85 else ". Gaps hide possible clearing; try other dates or a wider search window.")})
    if r.is_demo:
        checks.append({"label": "Season match", "status": "ok", "detail": "Not applicable to synthetic demo data."})
    else:
        g = season_gap_days(r.before_date, r.after_date)
        checks.append({"label": "Season match", "status": "ok" if g <= 30 else "warn" if g <= 60 else "bad",
                       "detail": f"Dates are {g} days apart in the yearly cycle" + ("." if g <= 30 else ". Leaf-off, drought or flooding can look like loss; compare the same season.")})
    checks.append({"label": "Time between images", "status": "warn" if days < 45 or days > 1100 else "ok",
                   "detail": f"{days} days" + (". Very short gaps make small changes hard to tell from noise." if days < 45 else ". Loss could have happened at any time in this span." if days > 1100 else ".")})
    if res:
        checks.append({"label": "Pixel size", "status": "ok" if res <= 12 else "warn",
                       "detail": f"About {res:.0f} m per pixel" + ("." if res <= 12 else ". Large boxes are analysed coarser than Sentinel-2's 10 m, so small clearings can be missed.")})
    if r.forest_area_ha < 1:
        checks.append({"label": "Forest baseline", "status": "bad", "detail": "Almost no forest-like pixels in the older image, so loss cannot be assessed here. Check the thresholds or the area."})
    elif forest_share < 10:
        checks.append({"label": "Forest baseline", "status": "warn", "detail": f"Forest-like pixels cover only {forest_share:.0f}% of the box, so percentages come from a small base."})
    else:
        checks.append({"label": "Forest baseline", "status": "ok", "detail": f"Forest-like pixels cover {forest_share:.0f}% of the box ({r.forest_area_ha:,.0f} ha)."})
    worst = "bad" if any(c["status"] == "bad" for c in checks) else "warn" if any(c["status"] == "warn" for c in checks) else "ok"
    reliability = {"level": {"ok": "High", "warn": "Medium", "bad": "Low"}[worst], "checks": checks,
                   "note": "Heuristic rating of input quality, not a statistical confidence."}

    # ---- risk
    score, basis = _risk(r.loss_ha, r.loss_pct_of_forest, r.fire_ha, sev)
    risk = {"level": RISK_ORDER[score], "score": score, "basis": basis}

    # ---- findings
    F = []
    if r.is_demo:
        F.append({"level": "info", "text": "This analysis uses synthetic demo imagery. It does not describe a real place."})
    if r.loss_ha > 0:
        F.append({"level": "bad" if score >= 3 else "warn", "text": f"Suspected forest loss is {r.loss_ha:.1f} ha, {r.loss_pct_of_forest:.2f}% of the {r.forest_area_ha:,.0f} ha that was forest-like in {r.before_date}."})
        if years >= 0.25:
            F.append({"level": "info", "text": f"Spread over {years:.1f} years that is roughly {r.loss_ha / years:.1f} ha per year, assuming the loss was gradual."})
    else:
        F.append({"level": "good", "text": f"No suspected forest loss between {r.before_date} and {r.after_date}."})
    if patches["count"]:
        txt = f"Loss falls in {patches['count']} separate patch{'es' if patches['count'] != 1 else ''}; the largest is {patches['largest_ha']:.1f} ha ({patches['top_share_pct']:.0f}% of all loss)."
        if patches["count"] >= 10 and patches["mean_ha"] < 0.5:
            txt += " Many small patches can point to selective or creeping clearing."
        elif patches["count"] <= 3 and patches["top_share_pct"] >= 60:
            txt += " The loss is concentrated in one main clearing."
        F.append({"level": "info", "text": txt})
    if r.fire_ha > 0:
        F.append({"level": "warn", "text": f"{r.fire_ha:.1f} ha shows a burn signature (dark near-infrared plus a large burn-index drop) and is counted separately from clearing."})
    if r.uncertain_ha > 0:
        F.append({"level": "warn" if r.uncertain_ha > r.loss_ha else "info",
                  "text": f"{r.uncertain_ha:.1f} ha lost some greenness without meeting the clearing rule" + (", more than the confirmed loss, so treat the loss figure as uncertain." if r.uncertain_ha > r.loss_ha else ". Likely seasonal change or thinning.")})
    if r.mean_ndvi_before is not None and r.mean_ndvi_after is not None:
        d = r.mean_ndvi_after - r.mean_ndvi_before
        F.append({"level": "info", "text": f"Mean NDVI over the original forest moved from {r.mean_ndvi_before:.2f} to {r.mean_ndvi_after:.2f} ({d:+.2f})."})
    prev = [h for h in history if h["id"] != r.id and h["after_date"] < str(r.after_date)]
    if prev:
        p = prev[-1]
        diff = r.loss_ha - p["loss_ha"]
        F.append({"level": "info", "text": f"Previous analysis of this area (#{p['id']}, {p['before_date']} to {p['after_date']}) found {p['loss_ha']:.1f} ha, so this one is "
                                           f"{'higher' if diff > 0 else 'lower' if diff < 0 else 'equal'}{f' by {abs(diff):.1f} ha' if diff else ''}. Only compare directly when the date pairs are similar."})
    F += [{"level": "warn", "text": f"{c['label']}: {c['detail']}"} for c in checks if c["status"] != "ok"]
    if cls is None:
        F.append({"level": "warn", "text": "The saved overlay image is missing, so hotspots cannot be located. Re-run the detection to regenerate it."})

    # ---- recommendations
    rec = []
    if score >= 3 and spots:
        rec.append(f"Verify hotspot #1 ({spots[0]['lat']:.4f}, {spots[0]['lon']:.4f}) with very-high-resolution imagery or a ground team before acting.")
    elif r.loss_ha > 0:
        rec.append("Review the hotspots on the map and confirm the largest ones in a recent high-resolution image.")
    if r.fire_ha > 0:
        rec.append("Cross-check the burn area against an active-fire source such as NASA FIRMS for the same dates.")
    if worst != "ok":
        rec.append("Improve input quality first: use dates in the same season, a lower cloud limit or a longer search window, then re-run.")
    if r.uncertain_ha > r.loss_ha > 0 or (r.uncertain_ha > 0 and r.loss_ha == 0):
        rec.append("Wait for the next clear scene to see whether the uncertain areas recover or turn into confirmed loss.")
    if r.loss_ha <= 0 and r.fire_ha <= 0:
        rec.append("No action needed now. Keep the area monitored to catch new clearing early.")
    if not monitored and not r.is_demo:
        rec.append("Save this area under Monitored locations so new scenes are checked automatically.")
    if not r.is_demo and r.loss_ha > 0:
        rec.append("Load the Global Forest Watch check below for an independent annual loss record of the same box.")

    hist = [{**h, "current": h["id"] == r.id} for h in history][-12:]
    return {
        "id": r.id, "grid": list(cls.shape) if cls is not None else None,
        "headline": (f"{r.loss_ha:.1f} ha of suspected forest loss ({r.loss_pct_of_forest:.2f}% of forest) in {place}." if r.loss_ha > 0
                     else f"No suspected forest loss detected in {place}."),
        "risk": risk, "reliability": reliability,
        "metrics": {"loss_ha": r.loss_ha, "loss_pct": r.loss_pct_of_forest, "uncertain_ha": r.uncertain_ha, "fire_ha": r.fire_ha, "forest_ha": r.forest_area_ha,
                    "total_ha": total_ha, "days": days, "annual_rate_ha": (r.loss_ha / years) if years >= 0.25 else None, "valid_pct": v, "resolution_m": res,
                    "ndvi_before": r.mean_ndvi_before, "ndvi_after": r.mean_ndvi_after},
        "classes": [{"key": "loss", "label": "Suspected loss", "ha": r.loss_ha, "color": "#ef4444"}, {"key": "uncertain", "label": "Uncertain", "ha": r.uncertain_ha, "color": "#facc15"},
                    {"key": "fire", "label": "Probable fire", "ha": r.fire_ha, "color": "#f97316"}, {"key": "stable", "label": "Stable forest", "ha": stable_ha, "color": "#22c55e"}],
        "hotspots": spots, "patches": patches, "findings": F, "recommendations": rec, "history": hist,
    }
