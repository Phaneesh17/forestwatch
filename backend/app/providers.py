"""All outbound calls to external services. API secrets never leave the backend."""
import io
import re
import time
import threading
from collections import OrderedDict
from datetime import date, timedelta
import httpx
import numpy as np
import tifffile
from .config import settings

TIMEOUT = httpx.Timeout(60.0, connect=10.0)
CDSE_ODATA = "https://catalogue.dataspace.copernicus.eu/odata/v1/Products"
GFW_API = "https://data-api.globalforestwatch.org"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
PHOTON = "https://photon.komoot.io/api/"
UA = {"User-Agent": "ForestWatchAI/1.1 (self-hosted deforestation monitoring)"}


class ProviderError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


EVALSCRIPT = """//VERSION=3
function setup(){return{input:[{bands:["B02","B03","B04","B08","B12","SCL","dataMask"],units:["REFLECTANCE","REFLECTANCE","REFLECTANCE","REFLECTANCE","REFLECTANCE","DN","DN"]}],
output:{bands:7,sampleType:"FLOAT32"}}}
function evaluatePixel(s){return [s.B02,s.B03,s.B04,s.B08,s.B12,s.SCL,s.dataMask];}"""

_tok = {"v": None, "exp": 0}
_tok_lock = threading.Lock()
_scene_cache = {}


def _token():
    if not settings.sh_configured:
        raise ProviderError("Satellite credentials missing. Set SH_CLIENT_ID and SH_CLIENT_SECRET in backend/.env.", 503)
    with _tok_lock:
        if _tok["v"] and time.time() < _tok["exp"] - 60:
            return _tok["v"]
        try:
            r = httpx.post(settings.sh_token_url, data={"grant_type": "client_credentials", "client_id": settings.sh_client_id,
                           "client_secret": settings.sh_client_secret}, timeout=TIMEOUT)
        except httpx.HTTPError as e:
            raise ProviderError(f"Could not reach the {settings.sh_provider} auth server: {e.__class__.__name__}")
        if r.status_code != 200:
            raise ProviderError(f"{settings.sh_provider} rejected the OAuth client ({r.status_code}). Check SH_CLIENT_ID / SH_CLIENT_SECRET and SH_PROVIDER.", 502)
        j = r.json()
        _tok.update(v=j["access_token"], exp=time.time() + j.get("expires_in", 300))
        return _tok["v"]


def grid_size(bbox, max_px=1024, target_m=10.0):
    import math
    w, s, e, n = bbox
    wm = (e - w) * 111_320 * math.cos(math.radians((s + n) / 2))
    hm = (n - s) * 110_574
    px_w, px_h = wm / target_m, hm / target_m
    k = min(1.0, max_px / max(px_w, px_h))
    return max(32, int(px_w * k)), max(32, int(px_h * k)), target_m / k


def fetch_scene(bbox, d_from: date, d_to: date, max_cloud: float):
    """Least-cloudy Sentinel-2 L2A mosaic within [d_from, d_to]. Returns (array HxWx7, meta)."""
    width, height, res = grid_size(bbox)
    key = (tuple(round(x, 5) for x in bbox), d_from, d_to, max_cloud)
    hit = _scene_cache.get(key)
    if hit and time.time() - hit[0] < 600:
        return hit[1], hit[2]
    body = {
        "input": {"bounds": {"bbox": list(bbox), "properties": {"crs": "http://www.opengis.net/def/crs/EPSG/0/4326"}},
                  "data": [{"type": "sentinel-2-l2a", "dataFilter": {
                      "timeRange": {"from": f"{d_from}T00:00:00Z", "to": f"{d_to}T23:59:59Z"},
                      "maxCloudCoverage": max_cloud, "mosaickingOrder": "leastCC"}}]},
        "output": {"width": width, "height": height, "responses": [{"identifier": "default", "format": {"type": "image/tiff"}}]},
        "evalscript": EVALSCRIPT,
    }
    try:
        r = httpx.post(f"{settings.sh_base}/api/v1/process", json=body, timeout=httpx.Timeout(120.0, connect=10.0),
                       headers={"Authorization": f"Bearer {_token()}", "Accept": "image/tiff"})
    except httpx.HTTPError as e:
        raise ProviderError(f"Satellite request failed: {e.__class__.__name__}")
    if r.status_code == 401:
        _tok["v"] = None
        raise ProviderError("Satellite service rejected the access token. Retry; if it persists check your OAuth client.", 502)
    if r.status_code == 429:
        raise ProviderError("Satellite service rate limit reached. Wait a minute and retry.", 429)
    if r.status_code != 200:
        raise ProviderError(f"Satellite service error {r.status_code}: {r.text[:200]}", 502)
    arr = tifffile.imread(io.BytesIO(r.content)).astype(np.float32)
    if arr.ndim == 3 and arr.shape[0] == 7 and arr.shape[-1] != 7:
        arr = np.moveaxis(arr, 0, -1)  # some TIFF writers return band-first
    if arr.ndim != 3 or arr.shape[-1] != 7:
        raise ProviderError("Unexpected image format returned by the satellite service.")
    meta = {"resolution_m": round(res, 1), "width": width, "height": height}
    if len(_scene_cache) > 6:
        _scene_cache.pop(min(_scene_cache, key=lambda k: _scene_cache[k][0]))
    _scene_cache[key] = (time.time(), arr, meta)
    return arr, meta


def search_products(bbox, d_from: date, d_to: date, max_cloud: float, top=40):
    """Copernicus Data Space OData catalogue (no auth needed for search)."""
    w, s, e, n = bbox
    poly = f"POLYGON(({w} {s},{e} {s},{e} {n},{w} {n},{w} {s}))"
    flt = (f"Collection/Name eq 'SENTINEL-2' and contains(Name,'MSIL2A') and "
           f"OData.CSC.Intersects(area=geography'SRID=4326;{poly}') and "
           f"ContentDate/Start ge {d_from}T00:00:00.000Z and ContentDate/Start le {d_to}T23:59:59.000Z and "
           f"Attributes/OData.CSC.DoubleAttribute/any(att:att/Name eq 'cloudCover' and att/OData.CSC.DoubleAttribute/Value le {max_cloud})")
    params = {"$filter": flt, "$orderby": "ContentDate/Start desc", "$top": top, "$expand": "Attributes"}
    try:
        r = httpx.get(CDSE_ODATA, params=params, timeout=TIMEOUT, headers=UA)
    except httpx.HTTPError as e:
        raise ProviderError(f"Copernicus catalogue unreachable: {e.__class__.__name__}")
    if r.status_code != 200:
        raise ProviderError(f"Copernicus catalogue error {r.status_code}: {r.text[:200]}")
    out = []
    for p in r.json().get("value", []):
        cc = next((a["Value"] for a in p.get("Attributes", []) if a.get("Name") == "cloudCover"), None)
        out.append({"id": p["Id"], "name": p["Name"], "date": p["ContentDate"]["Start"][:10],
                    "datetime": p["ContentDate"]["Start"], "cloud_cover": round(cc, 1) if cc is not None else None})
    return out


def gfw_tree_cover_loss(bbox):
    """Annual tree cover loss (UMD/Hansen) inside the bbox from the GFW Data API."""
    if not settings.gfw_api_key:
        raise ProviderError("GFW_API_KEY is not set. Create a key at globalforestwatch.org and add it to backend/.env.", 503)
    w, s, e, n = bbox
    geom = {"type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]]}
    sql = ("SELECT umd_tree_cover_loss__year AS year, SUM(area__ha) AS loss_ha FROM results "
           "WHERE umd_tree_cover_density_2000__threshold >= 30 GROUP BY umd_tree_cover_loss__year ORDER BY umd_tree_cover_loss__year")
    try:
        r = httpx.post(f"{GFW_API}/dataset/umd_tree_cover_loss/latest/query/json", json={"sql": sql, "geometry": geom},
                       headers={"x-api-key": settings.gfw_api_key, **UA}, timeout=httpx.Timeout(90.0, connect=10.0))
    except httpx.HTTPError as e:
        raise ProviderError(f"Global Forest Watch unreachable: {e.__class__.__name__}")
    if r.status_code in (401, 403):
        raise ProviderError("Global Forest Watch rejected the API key.", 502)
    if r.status_code != 200:
        raise ProviderError(f"Global Forest Watch error {r.status_code}: {r.text[:200]}")
    return [{"year": int(x["year"]), "loss_ha": round(float(x["loss_ha"]), 2)} for x in r.json().get("data", []) if x.get("year")]


# ---------------------------------------------------------------- place search
_COORD = re.compile(r"^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$")
_geo_cache: "OrderedDict[str, tuple[float, list]]" = OrderedDict()
_geo_lock = threading.Lock()
_geo_last = [0.0]
MIN_HALF_DEG = 0.01  # ~1.1 km: smallest box we ever zoom to, so a village or a pin is not shown at street level


def _box_around(lat, lon, half=MIN_HALF_DEG):
    return [max(-180.0, lon - half), max(-90.0, lat - half), min(180.0, lon + half), min(90.0, lat + half)]


def _sane_bbox(bb, lat, lon):
    """Nominatim/Photon boxes can be degenerate, tiny (a single building) or wrap the antimeridian."""
    try:
        w, s, e, n = (float(x) for x in bb)
    except (TypeError, ValueError):
        return _box_around(lat, lon)
    if not (-180 <= w < e <= 180 and -90 <= s < n <= 90):
        return _box_around(lat, lon)
    if (e - w) < MIN_HALF_DEG or (n - s) < MIN_HALF_DEG:
        return _box_around(lat, lon, max(MIN_HALF_DEG, (e - w) / 2, (n - s) / 2))
    return [w, s, e, n]


def _dedupe(rows):
    seen, out = set(), []
    for r in rows:
        k = (r["title"].lower(), round(r["lat"], 1), round(r["lon"], 1))
        if k in seen:
            continue
        seen.add(k)
        out.append(r)
    return out


def _nominatim(q, limit):
    params = {"q": q, "format": "jsonv2", "limit": limit, "addressdetails": 1, "dedupe": 1, "accept-language": "en"}
    if settings.geocoder_email:
        params["email"] = settings.geocoder_email
    with _geo_lock:  # Nominatim's usage policy: at most one request per second
        wait = 1.0 - (time.time() - _geo_last[0])
        if wait > 0:
            time.sleep(wait)
        try:
            r = httpx.get(NOMINATIM, params=params, headers=UA, timeout=12)
        finally:
            _geo_last[0] = time.time()
    if r.status_code != 200:
        raise ProviderError(f"Nominatim returned {r.status_code}")
    out = []
    for x in r.json():
        lat, lon = float(x["lat"]), float(x["lon"])
        a = x.get("address", {})
        title = x.get("name") or x["display_name"].split(",")[0]
        place = a.get("city") or a.get("town") or a.get("village") or a.get("municipality") or a.get("county") or a.get("state_district")
        parts = [p for p in (place, a.get("state"), a.get("country")) if p and p != title]
        bb = x.get("boundingbox") or []
        out.append({"title": title, "subtitle": ", ".join(dict.fromkeys(parts)), "kind": (x.get("addresstype") or x.get("type") or "").replace("_", " "),
                    "lat": lat, "lon": lon, "bbox": _sane_bbox([bb[2], bb[0], bb[3], bb[1]] if len(bb) == 4 else None, lat, lon),
                    "name": x["display_name"], "source": "OpenStreetMap"})
    return out


def _photon(q, limit):
    r = httpx.get(PHOTON, params={"q": q, "limit": limit, "lang": "en"}, headers=UA, timeout=12)
    if r.status_code != 200:
        raise ProviderError(f"Photon returned {r.status_code}")
    out = []
    for f in r.json().get("features", []):
        pr, (lon, lat) = f.get("properties", {}), f["geometry"]["coordinates"][:2]
        ext = pr.get("extent")  # [minLon, maxLat, maxLon, minLat]
        title = pr.get("name") or pr.get("city") or pr.get("state") or pr.get("country")
        if not title:
            continue
        parts = [p for p in (pr.get("city") if pr.get("city") != title else None, pr.get("state"), pr.get("country")) if p and p != title]
        out.append({"title": title, "subtitle": ", ".join(dict.fromkeys(parts)), "kind": (pr.get("osm_value") or "").replace("_", " "),
                    "lat": float(lat), "lon": float(lon), "bbox": _sane_bbox([ext[0], ext[3], ext[2], ext[1]] if ext else None, lat, lon),
                    "name": ", ".join([title] + parts), "source": "Photon / OpenStreetMap"})
    return out


def geocode(q, limit=8):
    """Place search. Accepts 'lat, lon' directly, otherwise Nominatim with Photon as a fallback."""
    q = " ".join(q.split())
    m = _COORD.match(q)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return [{"title": f"{lat:.5f}, {lon:.5f}", "subtitle": "Coordinates", "kind": "point", "lat": lat, "lon": lon,
                     "bbox": _box_around(lat, lon, 0.02), "name": f"{lat:.5f}, {lon:.5f}", "source": "Coordinates"}]
    key = q.lower()
    hit = _geo_cache.get(key)
    if hit and time.time() - hit[0] < 3600:
        return hit[1]
    rows, errs = [], []
    for fn in (_nominatim, _photon):
        try:
            rows = _dedupe(fn(q, limit))
        except (httpx.HTTPError, ProviderError, KeyError, ValueError, IndexError) as e:
            errs.append(str(e) or e.__class__.__name__)
            continue
        if rows:
            break
    if not rows and len(errs) == 2:
        raise ProviderError("Place search is temporarily unavailable. You can still type coordinates like 12.97, 77.59. (" + "; ".join(errs) + ")")
    _geo_cache[key] = (time.time(), rows)
    while len(_geo_cache) > 200:
        _geo_cache.popitem(last=False)
    return rows
