import base64
import hmac
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import date, datetime
from typing import Optional

import numpy as np
from fastapi import FastAPI, Depends, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select, func, delete
from sqlalchemy.orm import Session

from . import analysis as an, insights, providers, reports, services, storage
from .config import settings
from .db import engine, get_db, ensure_schema, db_error_text, DB_PROBLEM
from .models import User, MonitoredLocation, DeforestationAnalysis, DeforestationAlert
from .security import current_user, rate_limit

MIN_DATE, MAX_AREA_HA = date(2017, 1, 1), 100_000
API_VERSION = 3  # the frontend refuses to run against an older backend (e.g. a stale one still listening on port 8000)
ALERT_STATUS = "^(NEW|REVIEWED|DISMISSED)$"


@asynccontextmanager
async def lifespan(app):
    sched = None
    if not settings.on_vercel:  # on Vercel there is no always-on process: Vercel Cron calls /api/cron/tick instead
        ensure_schema()
        from apscheduler.schedulers.background import BackgroundScheduler
        sched = BackgroundScheduler(daemon=True)
        sched.add_job(services.scheduler_tick, "interval", minutes=settings.tick_minutes, max_instances=1, coalesce=True)
        sched.start()
    yield
    if sched:
        sched.shutdown(wait=False)


def check_access(request: Request):
    """Optional shared access code. With ACCESS_CODE unset the app is open (fine on your own computer). On a public URL set it."""
    if not settings.access_code:
        return
    p = request.url.path
    if p == "/api/health" or p.startswith("/api/cron/"):
        return
    if not hmac.compare_digest(request.headers.get("x-access-code", "").encode(), settings.access_code.encode()):
        raise HTTPException(401, "Access code required.")


app = FastAPI(title="ForestWatch AI", version="1.2.0", lifespan=lifespan, dependencies=[Depends(check_access)])
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
                   allow_credentials=False, allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["Authorization", "Content-Type", "X-Access-Code"])


@app.exception_handler(providers.ProviderError)
async def provider_error(_, e: providers.ProviderError):
    return JSONResponse({"detail": str(e), "provider_error": True}, status_code=e.status)


# ---------- validation helpers ----------
def check_bbox(b):
    if len(b) != 4 or not all(isinstance(x, (int, float)) for x in b):
        raise ValueError("bbox must be [west, south, east, north]")
    w, s, e, n = b
    if not (-180 <= w < e <= 180 and -90 <= s < n <= 90):
        raise ValueError("bbox out of range or not ordered west<east, south<north")
    ha = an.bbox_area_ha(b)
    if ha < 1: raise ValueError("Area is smaller than 1 ha")
    if ha > MAX_AREA_HA: raise ValueError(f"Area is {ha:,.0f} ha; the maximum is {MAX_AREA_HA:,} ha. Draw a smaller box.")
    return [float(x) for x in b]


def check_dates(before: date, after: date):
    if before >= after: raise ValueError("The older date must be before the recent date")
    if before < MIN_DATE: raise ValueError("Sentinel-2 L2A coverage starts in 2017")
    if after > date.today(): raise ValueError("The recent date cannot be in the future")


class BBoxModel(BaseModel):
    bbox: list[float]

    @field_validator("bbox")
    @classmethod
    def _b(cls, v): return check_bbox(v)


class Thresholds(BaseModel):
    ndvi_forest_min: Optional[float] = Field(None, ge=0.2, le=0.95)
    ndvi_loss_max: Optional[float] = Field(None, ge=0.0, le=0.8)
    ndvi_drop_min: Optional[float] = Field(None, ge=0.05, le=1.0)
    ndvi_uncertain_drop: Optional[float] = Field(None, ge=0.02, le=1.0)
    min_patch_pixels: Optional[int] = Field(None, ge=1, le=500)


class Compare(BBoxModel):
    before_date: date
    after_date: date
    max_cloud: float = Field(30, ge=0, le=100)
    window_days: int = Field(30, ge=1, le=120)

    @model_validator(mode="after")
    def _d(self):
        check_dates(self.before_date, self.after_date); return self


class Detect(Compare):
    location_id: Optional[int] = None
    place_name: Optional[str] = Field(None, max_length=200)
    thresholds: Optional[Thresholds] = None
    demo: bool = False


class LocationIn(BBoxModel):
    name: str = Field(min_length=1, max_length=160)


class MonitoringIn(BaseModel):
    enabled: bool
    frequency_days: int = Field(7, ge=1, le=60)


class StatusIn(BaseModel):
    status: str = Field(pattern=ALERT_STATUS)


class IdsIn(BaseModel):
    ids: list[int] = Field(max_length=500)


def parse_bbox(s: str):
    try:
        return check_bbox([float(x) for x in s.split(",")])
    except ValueError as e:
        raise HTTPException(422, str(e))


IMG_NAMES = ("before", "after", "before_ndvi", "after_ndvi", "before_false", "after_false", "overlay", "comparison")
BLANK_PNG = an._png(np.zeros((1, 1, 4), np.uint8))


def uid_img(rec): return {k: f"/api/analysis/{rec.id}/image/{k}" for k in IMG_NAMES}


def sev_of(loss_ha):
    return an.severity(loss_ha, services.sev_cfg()) if loss_ha and loss_ha > 0 else "NONE"


def analysis_out(r: DeforestationAnalysis, extra=None):
    d = {c: getattr(r, c) for c in ("id", "location_id", "bbox", "place_name", "method", "thresholds", "mean_ndvi_before", "mean_ndvi_after",
                                    "forest_area_ha", "loss_ha", "uncertain_ha", "fire_ha", "loss_pct_of_forest", "valid_pixel_pct", "confidence", "is_demo", "report_text")}
    d.update(before_date=str(r.before_date), after_date=str(r.after_date), created_at=r.created_at.isoformat() if r.created_at else None,
             total_area_ha=an.bbox_area_ha(r.bbox), images=uid_img(r), severity=sev_of(r.loss_ha),
             confidence_note="No validated model: this rule-based method does not report a statistical confidence.")
    d.update(extra or {})
    return d


def loc_out(l: MonitoredLocation):
    return {"id": l.id, "name": l.name, "bbox": [l.west, l.south, l.east, l.north], "area_ha": l.area_ha, "monitoring_enabled": l.monitoring_enabled,
            "frequency_days": l.frequency_days, "monitoring_status": l.monitoring_status, "monitoring_message": l.monitoring_message,
            "latest_observation": str(l.latest_observation) if l.latest_observation else None,
            "last_checked_at": l.last_checked_at.isoformat() if l.last_checked_at else None,
            "last_analysis_at": l.last_analysis_at.isoformat() if l.last_analysis_at else None,
            "created_at": l.created_at.isoformat() if l.created_at else None}


def alert_out(a: DeforestationAlert):
    return {"id": a.id, "analysis_id": a.analysis_id, "location_id": a.location_id, "location_name": a.location_name, "lat": a.lat, "lon": a.lon,
            "detection_date": str(a.detection_date), "loss_ha": a.loss_ha, "severity": a.severity, "status": a.status, "is_demo": a.is_demo,
            "reviewed_at": a.reviewed_at.isoformat() if a.reviewed_at else None, "created_at": a.created_at.isoformat() if a.created_at else None}


def own(db, model, id_, user):
    o = db.get(model, id_)
    if not o or o.user_id != user.id:
        raise HTTPException(404, "Not found.")
    return o


def area_key(bbox, demo):
    return tuple(round(x, 3) for x in bbox), bool(demo)


# ---------- system ----------
@app.get("/api/health")
def health():
    base = {"ok": False, "api": API_VERSION, "platform": "vercel" if settings.on_vercel else "local", "satellite_credentials": settings.sh_configured,
            "gfw_key": bool(settings.gfw_api_key), "access_required": bool(settings.access_code)}
    if DB_PROBLEM:
        return {**base, "database": "not configured", "message": DB_PROBLEM}
    try:
        ensure_schema()
        with engine.connect() as c:
            c.execute(select(1))
    except Exception as e:
        return {**base, "database": "error", "message": "Database connection failed. Check DATABASE_URL. (" + db_error_text(e) + ")"}
    return {**base, "ok": True, "database": "connected"}


@app.get("/api/cron/tick")
def cron_tick(request: Request):
    """Called by Vercel Cron (which sends 'Authorization: Bearer $CRON_SECRET'). Checks a limited slice of due locations."""
    expected = f"Bearer {settings.cron_secret}".encode()
    if not settings.cron_secret or not hmac.compare_digest(request.headers.get("authorization", "").encode(), expected):
        raise HTTPException(401, "Unauthorized.")
    return services.scheduler_tick(budget_s=40, max_checks=3)


# ---------- workspace owner (no sign-in) ----------
def _user_out(u):
    return {"id": u.id, "name": u.name, "email": u.email, "notify_email": u.notify_email, "smtp_configured": bool(settings.smtp_host)}


@app.get("/api/auth/me")
def me(u: User = Depends(current_user)):
    return _user_out(u)


@app.put("/api/auth/me")
def update_me(body: dict, u: User = Depends(current_user), db: Session = Depends(get_db)):
    if "notify_email" in body:
        u.notify_email = bool(body["notify_email"]); db.commit()
    return _user_out(u)


# ---------- place search / satellite ----------
@app.get("/api/geocode", dependencies=[Depends(rate_limit("geo", 40))])
def geocode(q: str = Query(min_length=2, max_length=120), user=Depends(current_user)):
    return providers.geocode(q)


@app.post("/api/satellite/compare", dependencies=[Depends(rate_limit("compare", 10))])
def sat_compare(p: Compare, db: Session = Depends(get_db), user: User = Depends(current_user)):
    b, a, meta = services.get_scenes(p.bbox, p.before_date, p.after_date, p.max_cloud, p.window_days, False)
    enc = lambda x: "data:image/jpeg;base64," + base64.b64encode(x).decode()
    vb, va = an.valid_mask(b), an.valid_mask(a)
    services.log(db, user.id, "compare", f"{p.before_date} vs {p.after_date}"); db.commit()
    pv = lambda rgb: enc(an._jpeg(rgb, 82, 900))
    side = lambda arr, v, k: {"truecolor": pv(an.true_color_rgb(arr)), "falsecolor": pv(an.false_color_rgb(arr)), "ndvi": pv(an.ndvi_rgb(arr)),
                              "mean_ndvi": float(an.ndvi(arr)[v].mean()) if v.any() else None, "valid_pct": float(v.mean() * 100),
                              "window": [str(meta[k]["from"]), str(meta[k]["to"])]}
    return {"before": side(b, vb, "before"), "after": side(a, va, "after"), "resolution_m": meta["resolution_m"], "is_demo": False}


@app.get("/api/forest/loss")
def forest_loss(bbox: str, user=Depends(current_user)):
    rows = providers.gfw_tree_cover_loss(parse_bbox(bbox))
    return {"source": "Global Forest Watch / UMD Hansen tree cover loss (canopy >= 30% in 2000)", "years": rows, "total_ha": round(sum(r["loss_ha"] for r in rows), 1)}


# ---------- analysis ----------
@app.post("/api/analysis/detect", dependencies=[Depends(rate_limit("detect", 10))])
def detect(p: Detect, db: Session = Depends(get_db), user: User = Depends(current_user)):
    loc = own(db, MonitoredLocation, p.location_id, user) if p.location_id else None
    th = p.thresholds.model_dump() if p.thresholds else None
    rec, st, alert, meta = services.run_detection(db, user, p.bbox, p.before_date, p.after_date, p.max_cloud, p.window_days, th, p.demo, loc, p.place_name)
    return analysis_out(rec, {"alert": alert_out(alert) if alert else None, "resolution_m": meta["resolution_m"],
                              "forest_mean_ndvi_before": st["forest_mean_ndvi_before"], "scene_mean_ndvi_before": st["mean_ndvi_before"],
                              "scene_mean_ndvi_after": st["mean_ndvi_after"]})


@app.get("/api/analysis/history")
def history(location_id: Optional[int] = None, limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = select(DeforestationAnalysis).where(DeforestationAnalysis.user_id == user.id)
    if location_id: q = q.where(DeforestationAnalysis.location_id == location_id)
    rows = db.scalars(q.order_by(DeforestationAnalysis.created_at.desc(), DeforestationAnalysis.id.desc()).limit(limit)).all()
    return [analysis_out(r) for r in rows]


@app.get("/api/analysis/{aid}")
def get_analysis(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return analysis_out(own(db, DeforestationAnalysis, aid, user))


@app.delete("/api/analysis/{aid}", status_code=204)
def delete_analysis(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    r = own(db, DeforestationAnalysis, aid, user)
    services.log(db, user.id, "analysis_deleted", f"#{r.id} {r.place_name}")
    db.delete(r); db.commit()
    storage.purge_legacy(aid)


@app.get("/api/analysis/{aid}/insights")
def analysis_insights(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    r = own(db, DeforestationAnalysis, aid, user)
    return _insights(db, r, user)


def _insights(db, r, user):
    key = area_key(r.bbox, r.is_demo)
    same = [x for x in db.scalars(select(DeforestationAnalysis).where(DeforestationAnalysis.user_id == user.id)
                                  .order_by(DeforestationAnalysis.after_date, DeforestationAnalysis.id).limit(500)).all() if area_key(x.bbox, x.is_demo) == key]
    hist = [{"id": x.id, "before_date": str(x.before_date), "after_date": str(x.after_date), "loss_ha": x.loss_ha, "loss_pct": x.loss_pct_of_forest} for x in same]
    return insights.build(r, insights.load_cls(_overlay_bytes(db, r.id)), services.sev_cfg(), hist, monitored=r.location_id is not None)


def _overlay_bytes(db, aid):
    got = storage.load(db, aid, "overlay")
    return got[0] if got else None


def _image_response(got):
    if got is None:  # an empty pixel keeps the page quiet; the insights endpoint reports the missing picture in words
        return Response(BLANK_PNG, media_type="image/png", headers={"X-Placeholder": "1", "Cache-Control": "no-store"})
    return Response(got[0], media_type=got[1], headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/analysis/{aid}/image/{name}")
def analysis_image(aid: int, name: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    own(db, DeforestationAnalysis, aid, user)
    if name not in IMG_NAMES:
        raise HTTPException(404, "Unknown image.")
    return _image_response(storage.load(db, aid, name))


@app.get("/api/analysis/{aid}/overlay")
def analysis_overlay(aid: int, show: str = Query("loss,uncertain,fire,stable", pattern="^[a-z,]{0,40}$"),
                     db: Session = Depends(get_db), user: User = Depends(current_user)):
    own(db, DeforestationAnalysis, aid, user)
    png = insights.filtered_overlay_png(_overlay_bytes(db, aid), [s for s in show.split(",") if s])
    return _image_response((png, "image/png") if png else None)


# ---------- alerts ----------
@app.get("/api/alerts/summary")
def alerts_summary(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.execute(select(DeforestationAlert.status, DeforestationAlert.severity, func.count(), func.coalesce(func.sum(DeforestationAlert.loss_ha), 0))
                      .where(DeforestationAlert.user_id == user.id).group_by(DeforestationAlert.status, DeforestationAlert.severity)).all()
    by_status, open_sev, open_ha = {"NEW": 0, "REVIEWED": 0, "DISMISSED": 0}, {"CRITICAL": 0, "HIGH": 0, "MEDIUM": 0, "LOW": 0}, 0.0
    for status, sev, n, ha in rows:
        by_status[status] = by_status.get(status, 0) + n
        if status == "NEW":
            open_sev[sev] = open_sev.get(sev, 0) + n
            open_ha += float(ha)
    return {"total": sum(by_status.values()), "by_status": by_status, "open_by_severity": open_sev, "open_loss_ha": round(open_ha, 1)}


@app.get("/api/alerts")
def alerts(severity: Optional[str] = Query(None, pattern="^(LOW|MEDIUM|HIGH|CRITICAL)$"), location_id: Optional[int] = None,
           status: Optional[str] = Query(None, pattern=ALERT_STATUS), db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = select(DeforestationAlert).where(DeforestationAlert.user_id == user.id)
    if severity: q = q.where(DeforestationAlert.severity == severity)
    if location_id: q = q.where(DeforestationAlert.location_id == location_id)
    if status: q = q.where(DeforestationAlert.status == status)
    return [alert_out(a) for a in db.scalars(q.order_by(DeforestationAlert.created_at.desc(), DeforestationAlert.id.desc()).limit(500)).all()]


@app.post("/api/alerts/review-all")
def review_all(p: IdsIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.scalars(select(DeforestationAlert).where(DeforestationAlert.user_id == user.id, DeforestationAlert.id.in_(p.ids), DeforestationAlert.status == "NEW")).all()
    now = datetime.utcnow()
    for a in rows:
        a.status, a.reviewed_at = "REVIEWED", now
    if rows:
        services.log(db, user.id, "alerts_reviewed", f"{len(rows)} alerts marked reviewed")
    db.commit()
    return {"updated": len(rows)}


@app.get("/api/alerts/{aid}")
def alert_detail(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    a = own(db, DeforestationAlert, aid, user)
    r = db.get(DeforestationAnalysis, a.analysis_id)
    if not r:
        raise HTTPException(404, "The analysis behind this alert was deleted.")
    cls = insights.load_cls(_overlay_bytes(db, r.id))
    spots = an.hotspots(cls, r.bbox, 3)[0] if cls is not None else []
    return {**alert_out(a), "analysis": analysis_out(r), "hotspots": spots}


def _set_status(db, a, status):
    a.status = status
    a.reviewed_at = None if status == "NEW" else datetime.utcnow()
    services.log(db, a.user_id, "alert_" + status.lower(), f"Alert {a.id} ({a.location_name})", a.analysis_id)
    db.commit()
    return alert_out(a)


@app.put("/api/alerts/{aid}/status")
def alert_status(aid: int, p: StatusIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return _set_status(db, own(db, DeforestationAlert, aid, user), p.status)


@app.put("/api/alerts/{aid}/review")
def review_alert(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return _set_status(db, own(db, DeforestationAlert, aid, user), "REVIEWED")


# ---------- locations & monitoring ----------
@app.get("/api/locations")
def locations(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [loc_out(l) for l in db.scalars(select(MonitoredLocation).where(MonitoredLocation.user_id == user.id).order_by(MonitoredLocation.created_at.desc(), MonitoredLocation.id.desc()))]


@app.post("/api/locations", status_code=201)
def add_location(p: LocationIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if db.scalar(select(func.count()).select_from(MonitoredLocation).where(MonitoredLocation.user_id == user.id)) >= 50:
        raise HTTPException(409, "Location limit (50) reached. Delete one first.")
    w, s, e, n = p.bbox
    l = MonitoredLocation(user_id=user.id, name=p.name.strip(), west=w, south=s, east=e, north=n, area_ha=an.bbox_area_ha(p.bbox))
    db.add(l); services.log(db, user.id, "location_added", l.name); db.commit()
    return loc_out(l)


@app.delete("/api/locations/{lid}", status_code=204)
def delete_location(lid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    l = own(db, MonitoredLocation, lid, user)
    ids = [x for x in db.scalars(select(DeforestationAnalysis.id).where(DeforestationAnalysis.location_id == lid))]
    services.log(db, user.id, "location_deleted", l.name)
    db.delete(l); db.commit()
    for i in ids:
        storage.purge_legacy(i)


@app.put("/api/locations/{lid}/monitoring")
def set_monitoring(lid: int, p: MonitoringIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    l = own(db, MonitoredLocation, lid, user)
    l.monitoring_enabled, l.frequency_days = p.enabled, p.frequency_days
    l.monitoring_status = "scheduled" if p.enabled else "idle"
    l.monitoring_message = (f"Checks for new Sentinel-2 scenes every {p.frequency_days} day(s). Sentinel-2 revisits each point about every 5 days, so this is periodic monitoring, not live video."
                            if p.enabled else "Monitoring paused.")
    db.commit()
    return loc_out(l)


@app.post("/api/locations/{lid}/check", dependencies=[Depends(rate_limit("check", 6))])
def check_now(lid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    l = own(db, MonitoredLocation, lid, user)
    res = services.check_location(db, l, user)
    services.log(db, user.id, "monitor_check", f"{l.name}: {res['status']}")
    db.commit()
    return {"result": res, "location": loc_out(l)}


# ---------- analytics & reports ----------
def _rows(db, user, source="all", date_from=None, date_to=None, unique=False):
    q = select(DeforestationAnalysis).where(DeforestationAnalysis.user_id == user.id)
    if source == "real": q = q.where(DeforestationAnalysis.is_demo.is_(False))
    if source == "demo": q = q.where(DeforestationAnalysis.is_demo.is_(True))
    if date_from: q = q.where(DeforestationAnalysis.after_date >= date_from)
    if date_to: q = q.where(DeforestationAnalysis.after_date <= date_to)
    rows = db.scalars(q.order_by(DeforestationAnalysis.after_date, DeforestationAnalysis.id)).all()
    return latest_per_area(rows) if unique else rows


def latest_per_area(rows):
    """rows must be oldest-first; the newest analysis of each area wins."""
    latest = {area_key(r.bbox, r.is_demo): r for r in rows}
    return sorted(latest.values(), key=lambda r: (r.after_date, r.id))


def build_summary(db, user, source, date_from, date_to, unique):
    every = _rows(db, user, source, date_from, date_to)
    rows = latest_per_area(every) if unique else every
    sev = services.sev_cfg()
    locs = db.scalars(select(MonitoredLocation).where(MonitoredLocation.user_id == user.id)).all()
    aq = select(DeforestationAlert).where(DeforestationAlert.user_id == user.id)
    if source == "real": aq = aq.where(DeforestationAlert.is_demo.is_(False))
    if source == "demo": aq = aq.where(DeforestationAlert.is_demo.is_(True))
    if date_from: aq = aq.where(DeforestationAlert.detection_date >= date_from)
    if date_to: aq = aq.where(DeforestationAlert.detection_date <= date_to)
    alerts_ = db.scalars(aq).all()

    monthly, yearly, area = defaultdict(lambda: [0.0, 0.0, 0.0]), defaultdict(float), defaultdict(lambda: {"loss": 0.0, "unc": 0.0, "fire": 0.0, "forest": 0.0, "n": 0, "last": None})
    for r in rows:
        m = monthly[r.after_date.strftime("%Y-%m")]
        m[0] += r.loss_ha; m[1] += r.uncertain_ha; m[2] += r.fire_ha
        yearly[str(r.after_date.year)] += r.loss_ha
        a = area[r.place_name or "Unnamed"]
        a["loss"] += r.loss_ha; a["unc"] += r.uncertain_ha; a["fire"] += r.fire_ha; a["forest"] += r.forest_area_ha; a["n"] += 1
        a["last"] = max(a["last"], r.after_date) if a["last"] else r.after_date
    forest = sum(r.forest_area_ha for r in rows)
    total = sum(an.bbox_area_ha(r.bbox) for r in rows)
    loss = sum(r.loss_ha for r in rows)
    latest = latest_per_area(every)
    sev_counts = {s: 0 for s in ("CRITICAL", "HIGH", "MEDIUM", "LOW")}
    for a in alerts_: sev_counts[a.severity] = sev_counts.get(a.severity, 0) + 1
    by_area = sorted(({"area": k, "analyses": v["n"], "loss_ha": round(v["loss"], 1), "uncertain_ha": round(v["unc"], 1), "fire_ha": round(v["fire"], 1),
                       "loss_pct": round(100 * v["loss"] / v["forest"], 2) if v["forest"] else 0.0, "latest": str(v["last"])} for k, v in area.items()), key=lambda x: -x["loss_ha"])[:10]
    return {
        "filters": {"source": source, "date_from": str(date_from) if date_from else None, "date_to": str(date_to) if date_to else None, "unique": unique},
        "kpis": {"analyses": len(every), "areas": len(latest), "demo_count": sum(r.is_demo for r in every), "loss_ha": loss, "uncertain_ha": sum(r.uncertain_ha for r in rows),
                 "fire_ha": sum(r.fire_ha for r in rows), "forest_ha": forest, "loss_pct": round(100 * loss / forest, 2) if forest else None,
                 "forest_cover_pct": round(100 * forest / total, 1) if total else None, "alerts_open": sum(a.status == "NEW" for a in alerts_), "alerts_total": len(alerts_),
                 "locations": len(locs), "monitored_area_ha": sum(l.area_ha for l in locs)},
        "monthly": [{"month": k, "loss_ha": round(v[0], 1), "uncertain_ha": round(v[1], 1), "fire_ha": round(v[2], 1)} for k, v in sorted(monthly.items())],
        "yearly": [{"year": k, "loss_ha": round(v, 1)} for k, v in sorted(yearly.items())],
        "by_area": by_area,
        "forest_by_area": sorted(({"area": r.place_name or "Unnamed", "forest_pct": round(100 * r.forest_area_ha / an.bbox_area_ha(r.bbox), 1), "date": str(r.after_date)} for r in latest if an.bbox_area_ha(r.bbox)),
                                 key=lambda x: -x["forest_pct"])[:12],
        "severity": [{"severity": s, "count": n} for s, n in sev_counts.items() if n],
        "log": [{"id": r.id, "place": r.place_name or "Unnamed", "before_date": str(r.before_date), "after_date": str(r.after_date), "loss_ha": r.loss_ha, "loss_pct": r.loss_pct_of_forest,
                 "uncertain_ha": r.uncertain_ha, "fire_ha": r.fire_ha, "forest_ha": r.forest_area_ha, "valid_pct": r.valid_pixel_pct, "is_demo": r.is_demo,
                 "severity": sev_of(r.loss_ha), "created_at": r.created_at.isoformat() if r.created_at else None} for r in reversed(every[-300:])],
    }


SOURCE_RE = "^(all|real|demo)$"


@app.get("/api/analytics/summary")
def summary(source: str = Query("all", pattern=SOURCE_RE), date_from: Optional[date] = None, date_to: Optional[date] = None, unique: bool = True,
            db: Session = Depends(get_db), user: User = Depends(current_user)):
    return build_summary(db, user, source, date_from, date_to, unique)


@app.get("/api/reports/csv")
def report_csv(source: str = Query("all", pattern=SOURCE_RE), date_from: Optional[date] = None, date_to: Optional[date] = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return Response(reports.analyses_csv(_rows(db, user, source, date_from, date_to), services.sev_cfg()), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="forestwatch_analyses.csv"'})


@app.get("/api/reports/summary-pdf")
def report_summary_pdf(source: str = Query("all", pattern=SOURCE_RE), date_from: Optional[date] = None, date_to: Optional[date] = None, unique: bool = True,
                       db: Session = Depends(get_db), user: User = Depends(current_user)):
    s = build_summary(db, user, source, date_from, date_to, unique)
    f = s["filters"]
    text = (f"Source: {'all imagery' if source == 'all' else 'real Sentinel-2 only' if source == 'real' else 'demo only'}  |  "
            f"Dates: {f['date_from'] or 'start'} to {f['date_to'] or 'today'}  |  Counting: {'latest analysis per area' if unique else 'every analysis'}")
    pdf = reports.summary_pdf(s["kpis"], s["monthly"], s["by_area"], s["severity"], s["log"], text)
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": 'attachment; filename="forestwatch_summary.pdf"'})


@app.get("/api/reports/pdf")
def report_pdf(analysis_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    r = own(db, DeforestationAnalysis, analysis_id, user)
    comparison = storage.load(db, r.id, "comparison")
    pdf = reports.analysis_pdf(r, comparison[0] if comparison else None, _insights(db, r, user))
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="forestwatch_report_{r.id}.pdf"'})
