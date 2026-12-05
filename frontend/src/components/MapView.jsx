import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import { Search, Crosshair, X, Loader2, MapPin } from "lucide-react";
import { api } from "../api";

const SEV_COLOR = { LOW: "#38bdf8", MEDIUM: "#facc15", HIGH: "#fb923c", CRITICAL: "#ef4444" };
const GFW = "https://tiles.globalforestwatch.org/umd_tree_cover_loss/latest/dynamic/{z}/{x}/{y}.png";
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";   // missing tiles stay transparent instead of showing broken icons
const toBounds = (b) => L.latLngBounds([b[1], b[0]], [b[3], b[2]]);
const hectares = (area) => { const ha = area / 1e4; return ha >= 100 ? `${Math.round(ha).toLocaleString()} ha` : ha >= 1 ? `${ha.toFixed(1)} ha` : `${Math.round(area).toLocaleString()} m²`; };

/**
 * Interactive map.
 *  onBBox  enables rectangle drawing and receives [west, south, east, north]
 *  onPlace receives the title of a chosen search result (to pre-fill a name field)
 *  points  [{id, lat, lon, severity, loss_ha, name, demo}] drawn as circles; onPointClick(id) + selected highlight one
 *  rects   [{name, bbox}] saved areas;  focus  a bbox to fly to
 */
export default function MapView({ bbox, onBBox, onPlace, points = [], rects = [], focus, height = 420, tools = true, onPointClick, selected }) {
  const el = useRef(null), m = useRef({}), coordEl = useRef(null), ctl = useRef(null);
  const cb = useRef({}); cb.current = { onBBox, onPlace, onPointClick };
  const [q, setQ] = useState(""), [hits, setHits] = useState([]), [cur, setCur] = useState(-1), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");

  useEffect(() => {
    const map = L.map(el.current, { center: [8, 20], zoom: 3, worldCopyJump: true, zoomControl: true });
    const tile = (url, o) => L.tileLayer(url, { maxZoom: 19, errorTileUrl: BLANK, ...o });
    const sat = tile(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { attribution: "Imagery © Esri, Maxar, Earthstar Geographics" });
    const osm = tile("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap contributors" });
    // satellite imagery has no names on it: without this layer a correct search hit looks like "the wrong place"
    const labels = tile(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { attribution: "Labels © Esri" });
    const gfw = tile(GFW, { opacity: 0.8, attribution: "Global Forest Watch / UMD" });
    sat.addTo(map); labels.addTo(map);
    L.control.layers({ Satellite: sat, "Street map": osm }, { "Place names": labels, "Tree-cover loss (GFW)": gfw }, { position: "topright" }).addTo(map);
    map.on("baselayerchange", (e) => { if (e.layer === osm) map.removeLayer(labels); else if (!map.hasLayer(labels)) labels.addTo(map); });   // the street map already has names
    m.current = { map, shapes: L.layerGroup().addTo(map), drawn: L.featureGroup().addTo(map), pin: L.layerGroup().addTo(map) };
    map.on("mousemove", (e) => { if (coordEl.current) coordEl.current.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`; });   // no React state: keeps panning smooth

    if (onBBox) {
      window.L = L;
      import("leaflet-draw").then(() => {
        if (!m.current.map) return;
        // leaflet-draw 1.0.4 throws "type is not defined" in strict-mode bundles while drawing; this replacement also shows hectares live
        L.GeometryUtil.readableArea = (area) => hectares(area);
        try { L.drawLocal.draw.handlers.rectangle.tooltip.start = "Click and drag to outline the area to analyse"; } catch { /* cosmetic */ }
        map.addControl(new L.Control.Draw({ position: "topleft", draw: { rectangle: { shapeOptions: { color: "#39ff88", weight: 2 }, showArea: true, metric: true }, polygon: false, polyline: false, circle: false, marker: false, circlemarker: false }, edit: false }));
        map.on(L.Draw.Event.CREATED, (e) => {
          m.current.drawn.clearLayers(); m.current.drawn.addLayer(e.layer);
          const b = e.layer.getBounds(); cb.current.onBBox?.([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        });
      });
    }
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); ctl.current?.abort(); map.remove(); m.current = {}; };
  }, []);

  useEffect(() => {  // the selected area
    const { drawn, map } = m.current; if (!map) return;
    drawn.clearLayers();
    if (bbox) L.rectangle(toBounds(bbox), { color: "#39ff88", weight: 2, fillOpacity: 0.05 }).addTo(drawn);
  }, [bbox]);

  useEffect(() => {  // saved areas and alert points
    const { shapes, map } = m.current; if (!map) return;
    shapes.clearLayers();
    rects.forEach((r) => L.rectangle(toBounds(r.bbox), { color: "#a3e635", weight: 1.5, fillOpacity: 0.08 }).bindTooltip(r.name).addTo(shapes));
    points.forEach((p) => {
      const on = p.id != null && p.id === selected, color = SEV_COLOR[p.severity] || "#fff";
      const c = L.circleMarker([p.lat, p.lon], { radius: 6 + Math.min(10, Math.sqrt(p.loss_ha || 1)) + (on ? 3 : 0), color: on ? "#fff" : color, fillColor: color, fillOpacity: on ? 0.85 : 0.5, weight: on ? 3 : 2 }).addTo(shapes);
      c.bindTooltip(`${p.name}: ${Number(p.loss_ha).toFixed(1)} ha${p.demo ? " (demo)" : ""}`);
      if (onPointClick) c.on("click", () => cb.current.onPointClick?.(p.id));
      if (on) c.bringToFront();
    });
  }, [points, rects, selected]);

  useEffect(() => { if (focus && m.current.map) m.current.map.flyToBounds(toBounds(focus), { maxZoom: 14, duration: 0.8 }); }, [focus]);

  function go(h, i) {
    const { map, pin } = m.current; if (!map) return;
    setCur(i); setOpen(false); pin.clearLayers();
    L.circleMarker([h.lat, h.lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#39ff88", fillOpacity: 1 })
      .bindTooltip(h.title, { permanent: true, direction: "top", offset: [0, -8] }).addTo(pin);
    map.fitBounds(toBounds(h.bbox), { maxZoom: 14, padding: [24, 24], animate: true, duration: 0.6 });
    cb.current.onPlace?.(h.title);
  }
  async function search(e) {
    e.preventDefault();
    const text = q.trim(); if (text.length < 2) return;
    ctl.current?.abort(); const c = (ctl.current = new AbortController());
    setBusy(true); setErr(""); setHits([]); setCur(-1);
    try {
      const r = await api.get(`/api/geocode?q=${encodeURIComponent(text)}`, { signal: c.signal, timeout: 30000 });
      if (!r.length) setErr(`No match for “${text}”. Try the city or district name, or type coordinates like 12.97, 77.59.`);
      else { setHits(r); go(r[0], 0); setOpen(false); }
    } catch (x) { if (!c.signal.aborted) setErr(x.message); } finally { if (ctl.current === c) setBusy(false); }
  }
  function clear() { ctl.current?.abort(); setQ(""); setHits([]); setErr(""); setCur(-1); setOpen(false); setBusy(false); m.current.pin?.clearLayers(); }
  const useView = () => { const b = m.current.map.getBounds(); cb.current.onBBox?.([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]); };
  const chosen = hits[cur];

  return (
    <div className="relative overflow-hidden rounded-xl border border-white/10" style={{ height }}>
      <div ref={el} className="h-full w-full" role="application" aria-label="Interactive satellite map" />
      {tools && (
        <div className={`absolute top-3 z-[1000] w-[min(360px,calc(100%-9rem))] ${onBBox ? "left-14" : "left-12"}`}>
          <form onSubmit={search} className="flex gap-1" role="search">
            <div className="relative flex-1">
              <input className="input bg-black/75 pr-8" placeholder="Search a place or type lat, lon" value={q} onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && (setOpen(false), setErr(""))} aria-label="Search places" autoComplete="off" />
              {(q || hits.length > 0) && <button type="button" onClick={clear} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/50 hover:text-white" aria-label="Clear search"><X className="h-4 w-4" /></button>}
            </div>
            <button className="btn px-3" disabled={busy || q.trim().length < 2} aria-label="Search">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}</button>
          </form>
          {err && <div role="alert" className="mt-1 rounded bg-black/85 p-2 text-xs text-red-300">{err}</div>}
          {chosen && !open && (
            <div className="mt-1 flex items-center gap-2 rounded bg-black/80 px-2 py-1.5 text-xs">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-neon" />
              <span className="min-w-0 flex-1 truncate"><b>{chosen.title}</b>{chosen.subtitle && <span className="text-white/55"> · {chosen.subtitle}</span>}</span>
              {hits.length > 1 && <button className="shrink-0 text-neon underline" onClick={() => setOpen(true)}>Not it? {hits.length - 1} more</button>}
            </div>
          )}
          {open && hits.length > 0 && (
            <ul role="listbox" aria-label="Search results" className="mt-1 max-h-64 overflow-auto rounded-lg bg-black/90 text-xs">
              {hits.map((h, i) => (
                <li key={`${h.lat},${h.lon},${i}`} role="option" aria-selected={i === cur}>
                  <button className={`w-full px-3 py-2 text-left hover:bg-white/10 ${i === cur ? "bg-white/10" : ""}`} onClick={() => go(h, i)}>
                    <span className="font-semibold">{h.title}</span>{h.kind && <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-white/60">{h.kind}</span>}
                    {h.subtitle && <span className="block text-white/55">{h.subtitle}</span>}
                  </button>
                </li>))}
            </ul>
          )}
        </div>
      )}
      {tools && onBBox && (
        <button className="btn-ghost absolute bottom-6 left-3 z-[1000] bg-black/75 py-1 text-xs" onClick={useView}><Crosshair className="h-3.5 w-3.5" />Use current view</button>
      )}
      <div ref={coordEl} className="pointer-events-none absolute bottom-6 right-3 z-[1000] rounded bg-black/75 px-2 py-1 font-mono text-xs text-white/80">Move over the map</div>
    </div>
  );
}
