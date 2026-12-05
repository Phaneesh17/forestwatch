import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Download, FlaskConical, BookmarkPlus } from "lucide-react";
import { api, bboxAreaHa, MAX_AREA_HA } from "../api";
import MapView from "../components/MapView.jsx";
import { Page, Card, Stat, Spinner, ErrorBox, DemoBanner, Legend, Img, Badge, Segmented, SEV, defaultDates, today, fmt } from "../components/Ui.jsx";

const TABS = [["truecolor", "True colour"], ["falsecolor", "False colour"], ["ndvi", "NDVI"]];
const KEY = { truecolor: "", falsecolor: "_false", ndvi: "_ndvi" };
const TH_FIELDS = [["ndvi_forest_min", "Forest NDVI ≥"], ["ndvi_loss_max", "Loss NDVI ≤"], ["ndvi_drop_min", "Min NDVI drop"], ["ndvi_uncertain_drop", "Uncertain drop"]];

export default function Detect() {
  const nav = useLocation(), d = defaultDates();
  const [bbox, setBbox] = useState(nav.state?.bbox || null), [locId, setLocId] = useState(nav.state?.locationId || null), [place, setPlace] = useState(nav.state?.name || "");
  const [focus] = useState(nav.state?.bbox || null);
  const [before, setBefore] = useState(d.before), [after, setAfter] = useState(d.after), [cloud, setCloud] = useState(30), [win, setWin] = useState(30);
  const [th, setTh] = useState({ ndvi_forest_min: 0.6, ndvi_loss_max: 0.35, ndvi_drop_min: 0.25, ndvi_uncertain_drop: 0.15 });
  const [tab, setTab] = useState("truecolor"), [showOv, setShowOv] = useState(true), [busy, setBusy] = useState(""), [err, setErr] = useState(null);
  const [preview, setPreview] = useState(null), [res, setRes] = useState(null), [saved, setSaved] = useState("");

  const ha = bbox ? bboxAreaHa(bbox) : 0;
  const areaProblem = !bbox ? "" : ha > MAX_AREA_HA ? `This area is ${Math.round(ha).toLocaleString()} ha. The limit is ${MAX_AREA_HA.toLocaleString()} ha: draw a smaller box.` : ha < 1 ? "This area is under 1 ha: draw a larger box." : "";
  const dateProblem = before >= after ? "The older date must be before the recent date." : after > today() ? "The recent date cannot be in the future." : before < "2017-01-01" ? "Sentinel-2 L2A coverage starts in 2017." : "";
  const blocked = !bbox || !!areaProblem || !!dateProblem || !!busy;

  const body = (extra = {}) => ({ bbox, before_date: before, after_date: after, max_cloud: cloud, window_days: win, ...extra });
  async function run(kind, demo = false) {
    setErr(null); setBusy(kind); setSaved("");
    try {
      if (kind === "preview") { setRes(null); setPreview(await api.post("/api/satellite/compare", body())); }
      else { setPreview(null); setRes(await api.post("/api/analysis/detect", body({ demo, location_id: locId, place_name: place.trim() || undefined, thresholds: th }))); window.dispatchEvent(new Event("fw:alerts")); }
    } catch (e) { setErr(e); } finally { setBusy(""); }
  }
  async function saveArea() {
    try { await api.post("/api/locations", { name: place.trim(), bbox }); setSaved(`Saved “${place.trim()}”. Turn on monitoring under Monitored locations.`); } catch (e) { setErr(e); }
  }
  useEffect(() => { if (res) setTab("truecolor"); }, [res?.id]);

  const L = res ? res.images[`before${KEY[tab]}`] : preview?.before[tab], R = res ? res.images[`after${KEY[tab]}`] : preview?.after[tab];
  const thSet = (k) => (e) => setTh({ ...th, [k]: parseFloat(e.target.value) });

  return (
    <Page title="Deforestation detection" subtitle="Search a place, outline an area, pick two dates in the same season and run the comparison.">
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="space-y-2">
          <MapView height={400} bbox={bbox} focus={focus} onPlace={(t) => setPlace((p) => p || t)}
            onBBox={(b) => { setBbox(b); setLocId(null); setRes(null); setPreview(null); setSaved(""); }} />
          {bbox ? <p className="font-mono text-xs text-white/50">{fmt(ha, 0)} ha · W {bbox[0].toFixed(4)} S {bbox[1].toFixed(4)} E {bbox[2].toFixed(4)} N {bbox[3].toFixed(4)}{locId ? " · linked to a monitored location" : ""}</p>
            : <p className="text-sm text-white/55">Use the square tool at the top-left of the map to outline an area (up to {MAX_AREA_HA.toLocaleString()} ha), or zoom in and press “Use current view”.</p>}
          {areaProblem && <p role="alert" className="text-sm text-orange-300">{areaProblem}</p>}
        </div>
        <Card title="Analysis settings">
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label" htmlFor="b">Older image date</label><input id="b" type="date" className="input" value={before} onChange={(e) => setBefore(e.target.value)} /></div>
            <div><label className="label" htmlFor="a">Recent image date</label><input id="a" type="date" className="input" max={today()} value={after} onChange={(e) => setAfter(e.target.value)} /></div>
            <div><label className="label" htmlFor="c">Max cloud cover %</label><input id="c" type="number" min="0" max="100" className="input" value={cloud} onChange={(e) => setCloud(+e.target.value)} /></div>
            <div><label className="label" htmlFor="w">Search window (days)</label><input id="w" type="number" min="1" max="120" className="input" value={win} onChange={(e) => setWin(+e.target.value)} /></div>
            <div className="col-span-2"><label className="label" htmlFor="p">Place name (fills in from search)</label><input id="p" className="input" maxLength={160} value={place} onChange={(e) => setPlace(e.target.value)} /></div>
          </div>
          {dateProblem && <p role="alert" className="mt-2 text-sm text-orange-300">{dateProblem}</p>}
          <details className="mt-3 text-sm"><summary className="cursor-pointer text-white/70">Detection thresholds</summary>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {TH_FIELDS.map(([k, t]) => <div key={k}><label className="label" htmlFor={k}>{t}</label><input id={k} type="number" step="0.01" min="0" max="1" className="input" value={th[k]} onChange={thSet(k)} /></div>)}
            </div>
            <p className="mt-2 text-xs text-white/45">Defaults suit humid tropical forest. Dry forest and savanna usually need lower values.</p></details>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={blocked} onClick={() => run("preview")}>Preview images</button>
            <button className="btn" disabled={blocked} onClick={() => run("detect")}>Run detection</button>
            <button className="btn-ghost" disabled={!bbox || !!areaProblem || !place.trim()} onClick={saveArea} title={place.trim() ? "Save this area to Monitored locations" : "Enter a place name first"}><BookmarkPlus className="h-4 w-4" />Save area</button>
          </div>
          {saved && <p className="mt-2 text-sm text-neon">{saved} <Link className="underline" to="/locations">Open</Link></p>}
          {busy && <div className="mt-3"><Spinner text={busy === "preview" ? "Fetching both Sentinel-2 scenes…" : "Fetching scenes and analysing change… this can take up to a minute."} /></div>}
        </Card>
      </div>

      {err && <div className="mt-4"><ErrorBox error={err}>
        {err.providerError && <div className="mt-2"><button className="btn-ghost" onClick={() => run("detect", true)}><FlaskConical className="h-4 w-4" />Run on synthetic demo data instead</button></div>}</ErrorBox></div>}

      {(res || preview) && <div className="mt-4 space-y-4">
        {res?.is_demo && <DemoBanner />}
        <Card title={res ? "Historical vs recent" : "Image preview (not yet analysed)"} right={
          <div className="flex flex-wrap items-center gap-2"><Segmented label="Image type" value={tab} onChange={setTab} options={TABS} />
            {res && <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={showOv} onChange={(e) => setShowOv(e.target.checked)} />Loss overlay</label>}</div>}>
          <div className="grid gap-3 md:grid-cols-2">
            <figure><Img src={L} alt="Historical satellite image" className="w-full rounded-lg" /><figcaption className="mt-1 text-xs text-white/60">Historical · {res ? res.before_date : before}</figcaption></figure>
            <figure className="relative"><Img src={R} alt="Recent satellite image" className="w-full rounded-lg" />
              {res && showOv && <Img src={res.images.overlay} alt="Suspected change overlay" className="pointer-events-none absolute left-0 top-0 w-full rounded-lg" />}
              <figcaption className="mt-1 text-xs text-white/60">Recent · {res ? res.after_date : after}</figcaption></figure>
          </div>
          {res && <div className="mt-3"><Legend /></div>}
          {preview && <p className="mt-2 text-xs text-white/50">Mean NDVI {fmt(preview.before.mean_ndvi, 3)} → {fmt(preview.after.mean_ndvi, 3)} · usable pixels {fmt(preview.before.valid_pct, 0)}% / {fmt(preview.after.valid_pct, 0)}% · {preview.resolution_m} m per pixel</p>}
        </Card>

        {res && <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Suspected forest loss" value={fmt(res.loss_ha)} unit="ha" tone="text-red-400" note={`${fmt(res.loss_pct_of_forest, 2)}% of ${fmt(res.forest_area_ha, 0)} ha forest`} />
            <Stat label="Uncertain change" value={fmt(res.uncertain_ha)} unit="ha" tone="text-yellow-300" note="Possible seasonal change" />
            <Stat label="Probable fire scar" value={fmt(res.fire_ha)} unit="ha" tone="text-orange-300" />
            <Stat label="Forest NDVI before → after" value={`${fmt(res.mean_ndvi_before, 2)} → ${fmt(res.mean_ndvi_after, 2)}`} tone="text-white" note={`${fmt(res.valid_pixel_pct, 0)}% of pixels usable · ${res.resolution_m ? `${res.resolution_m} m/pixel` : "synthetic grid"}`} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {res.alert && <Badge cls={SEV[res.alert.severity]}>Alert: {res.alert.severity}</Badge>}
            <Link className="btn" to="/ai" state={{ id: res.id }}>Full AI analysis</Link>
            <button className="btn-ghost" onClick={() => api.download(`/api/reports/pdf?analysis_id=${res.id}`, `forestwatch_report_${res.id}.pdf`).catch(setErr)}><Download className="h-4 w-4" />PDF report</button>
            <button className="btn-ghost" onClick={() => api.download(res.images.comparison, `comparison_${res.id}.png`).catch(setErr)}><Download className="h-4 w-4" />Comparison image</button>
          </div></>}
      </div>}
    </Page>
  );
}
