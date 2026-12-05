import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import numpy as np
from app import analysis as an

TH = dict(ndvi_forest_min=0.6, ndvi_loss_max=0.35, ndvi_drop_min=0.25, ndvi_uncertain_drop=0.15, nbr_burn_drop=0.27, burn_max_nir=0.18, min_patch_pixels=8)
BBOX = [-60.0, -3.0, -59.9, -2.9]  # ~11 km x 11 km


def test_synthetic_pair():
    b, a = an.synthetic_pair()
    st, cls = an.detect(b, a, BBOX, TH)
    assert st["loss_ha"] > 0 and st["uncertain_ha"] > 0
    assert (cls == 3).sum() > 0
    assert st["fire_ha"] > 0 and st["loss_ha"] > st["fire_ha"] * 0.5
    assert (cls[:80, 330:] != 3).all(), "cloud corner must never be classed as loss"
    assert 0 < st["loss_pct_of_forest"] < 25
    assert st["mean_ndvi_before"] > st["mean_ndvi_after"]
    assert an.overlay_png(cls)[:4] == b"\x89PNG"


def test_no_change_gives_no_loss():
    b, _ = an.synthetic_pair()
    st, cls = an.detect(b, b.copy(), BBOX, TH)
    assert st["loss_ha"] == 0 and st["uncertain_ha"] == 0


def test_area_math():
    ha = an.pixel_area_ha([0, 0, 0.1, 0.1], (100, 100))
    assert abs(ha * 10000 - (11132 * 11057) / 10000) < 5


def test_severity():
    s = dict(medium=10, high=50, critical=200)
    assert [an.severity(x, s) for x in (1, 10, 50, 200)] == ["LOW", "MEDIUM", "HIGH", "CRITICAL"]


def test_hotspots_locate_the_clearings():
    b, a = an.synthetic_pair()
    st, cls = an.detect(b, a, BBOX, TH)
    spots, summary = an.hotspots(cls, BBOX)
    assert summary["count"] == len(spots) == 2 and spots[0]["ha"] > spots[1]["ha"]
    # the synthetic scene clears a disc centred at 62% across / 40% down
    assert abs(spots[0]["x_pct"] - 62) < 1.5 and abs(spots[0]["y_pct"] - 40) < 1.5
    assert BBOX[0] < spots[0]["lon"] < BBOX[2] and BBOX[1] < spots[0]["lat"] < BBOX[3]
    assert abs(sum(s["share_pct"] for s in spots) - 100) < 0.5
    assert an.hotspots(np.zeros((10, 10), np.uint8), BBOX)[0] == []


def test_insights_roundtrip_and_risk(tmp_path=None):
    import tempfile, pathlib
    from datetime import date
    from types import SimpleNamespace as NS
    from app import insights
    b, a = an.synthetic_pair()
    st, cls = an.detect(b, a, BBOX, TH)
    p = pathlib.Path(tempfile.mkdtemp()) / "overlay.png"; p.write_bytes(an.overlay_png(cls))
    back = insights.load_cls(p)
    assert ((cls == 3) == (back == 3)).all()
    r = NS(id=1, bbox=BBOX, before_date=date(2025, 9, 1), after_date=date(2026, 9, 3), is_demo=True, place_name="T", forest_area_ha=st["forest_area_ha"], loss_ha=st["loss_ha"],
           uncertain_ha=st["uncertain_ha"], fire_ha=st["fire_ha"], loss_pct_of_forest=st["loss_pct_of_forest"], valid_pixel_pct=96.0, mean_ndvi_before=0.8, mean_ndvi_after=0.7)
    out = insights.build(r, back, dict(medium=10, high=50, critical=200), [], False)
    assert out["risk"]["level"] == "Severe" and out["hotspots"] and out["recommendations"]
    r.loss_ha = r.fire_ha = r.uncertain_ha = r.loss_pct_of_forest = 0
    assert insights.build(r, back, dict(medium=10, high=50, critical=200), [], True)["risk"]["level"] == "None"
    only = insights.filtered_overlay_png(p, ["loss"])
    assert only[:4] == b"\x89PNG"


def _flood_fill_count(mask, eight):
    """Slow, obviously-correct reference for connected components."""
    H, W = mask.shape; seen = np.zeros_like(mask, bool); n = 0
    nb = [(-1, 0), (1, 0), (0, -1), (0, 1)] + ([(-1, -1), (-1, 1), (1, -1), (1, 1)] if eight else [])
    for i in range(H):
        for j in range(W):
            if mask[i, j] and not seen[i, j]:
                n += 1; stack = [(i, j)]; seen[i, j] = True
                while stack:
                    y, x = stack.pop()
                    for dy, dx in nb:
                        yy, xx = y + dy, x + dx
                        if 0 <= yy < H and 0 <= xx < W and mask[yy, xx] and not seen[yy, xx]:
                            seen[yy, xx] = True; stack.append((yy, xx))
    return n


def test_labeling_matches_flood_fill():
    from app.labeling import label, sizes
    rng = np.random.default_rng(0)
    for H, W in [(1, 1), (1, 12), (12, 1), (9, 9), (23, 31)]:
        for p in (0.1, 0.3, 0.5, 0.7):
            m = rng.random((H, W)) < p
            for eight in (False, True):
                lab, k = label(m, eight)
                assert k == _flood_fill_count(m, eight)
                assert (lab > 0).tolist() == m.tolist()
                assert sizes(lab, k).sum() == m.sum()
    assert label(np.zeros((5, 5), bool))[1] == 0
    cb = (np.indices((10, 10)).sum(0) % 2).astype(bool)
    assert label(cb)[1] == 50 and label(cb, True)[1] == 1


def test_database_url_normalisation():
    from app.config import _norm_db
    assert _norm_db("postgres://u:p@h/db?sslmode=require") == "postgresql+psycopg2://u:p@h/db?sslmode=require"
    assert _norm_db("postgresql://u:p@h/db?supa=x&sslmode=require") == "postgresql+psycopg2://u:p@h/db?sslmode=require"
    assert _norm_db("sqlite:///./x.db") == "sqlite:///./x.db"


if __name__ == "__main__":
    for f in (test_synthetic_pair, test_no_change_gives_no_loss, test_area_math, test_severity, test_hotspots_locate_the_clearings, test_insights_roundtrip_and_risk, test_labeling_matches_flood_fill, test_database_url_normalisation):
        f(); print("PASS", f.__name__)
