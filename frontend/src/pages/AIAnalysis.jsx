import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, ExternalLink, Copy, Trash2, CheckCircle2, AlertTriangle, XCircle, Info, ScanSearch } from "lucide-react";
import { api, bboxStr } from "../api";
import { useFetch, useAction } from "../hooks";
import { Page, Card, Spinner, Skeleton, ErrorBox, Empty, DemoBanner, Img, Badge, Segmented, RISK, SEV, gmaps, fmt, chartTheme } from "../components/Ui.jsx";

const LEVEL_ICON = { good: [CheckCircle2, "text-neon"], info: [Info, "text-sky-300"], warn: [AlertTriangle, "text-yellow-300"], bad: [XCircle, "text-red-400"] };
const CHECK_ICON = { ok: LEVEL_ICON.good, warn: LEVEL_ICON.warn, bad: LEVEL_ICON.bad };
const BASES = [["", "True colour"], ["_false", "False colour"], ["_ndvi", "NDVI"]];
const CLASSES = [["loss", "Loss", "#ef4444"], ["uncertain", "Uncertain", "#facc15"], ["fire", "Fire", "#f97316"], ["stable", "Stable", "#22c55e"]];
const TH_FIELDS = [["ndvi_forest_min", "Forest NDVI ≥"], ["ndvi_loss_max", "Loss NDVI ≤"], ["ndvi_drop_min", "Min NDVI drop"], ["ndvi_uncertain_drop", "Uncertain drop"]];

function ChangeViewer({ a, ins, hot, onHot }) {
  const [mode, setMode] = useState("slider"), [base, setBase] = useState(""), [pos, setPos] = useState(50), [opacity, setOpacity] = useState(0.9), [markers, setMarkers] = useState(true);
  const [show, setShow] = useState({ loss: true, uncertain: true, fire: true, stable: false });
  const keys = CLASSES.map(([k]) => k).filter((k) => show[k]);
  const overlay = !keys.length ? null : keys.length === 4 ? a.images.overlay : `/api/analysis/${a.id}/overlay?show=${keys.join(",")}`;
  const aspect = ins?.grid ? ins.grid[1] / ins.grid[0] : 1;
  const fill = "absolute inset-0 h-full w-full object-fill";
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="View" value={mode} onChange={setMode} options={[["slider", "Before / after"], ["overlay", "Recent + changes"]]} />
        <Segmented label="Image type" value={base} onChange={setBase} options={BASES} />
      </div>
      <div className="relative w-full select-none overflow-hidden rounded-lg bg-black" style={{ aspectRatio: aspect }}>
        <Img src={a.images[`after${base}`]} alt="Recent satellite image" className={fill} />
        {overlay && <Img src={overlay} alt="Classified change overlay" className={`${fill} pointer-events-none`} style={{ opacity }} />}
        {mode === "slider" && <>
          <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}><Img src={a.images[`before${base}`]} alt="Older satellite image" className={fill} /></div>
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow" style={{ left: `${pos}%` }} />
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-2 py-0.5 text-xs">Before · {a.before_date}</span>
          <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/70 px-2 py-0.5 text-xs">After · {a.after_date}</span>
        </>}
        {markers && ins?.hotspots.map((h) => (
          <button key={h.rank} onClick={() => onHot(h.rank)} aria-label={`Hotspot ${h.rank}: ${h.ha} hectares`} title={`Hotspot ${h.rank}: ${fmt(h.ha)} ha`}
            className={`absolute grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 text-[11px] font-bold text-white shadow ${hot === h.rank ? "border-neon bg-red-600 ring-4 ring-neon/40" : "border-white bg-red-600/90"}`}
            style={{ left: `${h.x_pct}%`, top: `${h.y_pct}%` }}>{h.rank}</button>))}
      </div>
      {mode === "slider" && <input type="range" min="0" max="100" value={pos} onChange={(e) => setPos(+e.target.value)} className="mt-2 w-full accent-[#39ff88]" aria-label="Before and after position" />}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        {CLASSES.map(([k, t, c]) => (
          <label key={k} className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={show[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} /><i className="h-3 w-3 rounded-sm" style={{ background: c }} />{t}</label>))}
        <label className="flex items-center gap-1.5">Opacity<input type="range" min="0.2" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(+e.target.value)} className="w-24 accent-[#39ff88]" aria-label="Overlay opacity" /></label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={markers} onChange={(e) => setMarkers(e.target.checked)} />Hotspot markers</label>
      </div>
    </>
  );
}

function Hotspots({ list, hot, onHot }) {
  const [copied, setCopied] = useState(null);
  const copy = (h) => { navigator.clipboard?.writeText(`${h.lat}, ${h.lon}`).then(() => { setCopied(h.rank); setTimeout(() => setCopied(null), 1500); }).catch(() => {}); };
  if (!list.length) return <Empty>No loss patches to list.</Empty>;
  return (
    <div className="overflow-x-auto"><table className="w-full">
      <thead><tr><th className="th">#</th><th className="th">Area</th><th className="th">Share</th><th className="th">Coordinates</th><th className="th">Looks like</th><th className="th" /></tr></thead>
      <tbody>{list.map((h) => (
        <tr key={h.rank} onClick={() => onHot(h.rank)} className={`cursor-pointer border-t border-white/5 ${hot === h.rank ? "bg-neon/10" : "hover:bg-white/5"}`}>
          <td className="td font-bold">{h.rank}</td><td className="td">{fmt(h.ha)} ha</td><td className="td">{fmt(h.share_pct, 0)}%</td>
          <td className="td font-mono text-xs">{h.lat.toFixed(5)}, {h.lon.toFixed(5)}</td><td className="td text-xs text-white/70">{h.shape}</td>
          <td className="td"><div className="flex gap-1">
            <button className="btn-ghost px-2 py-1" onClick={(e) => { e.stopPropagation(); copy(h); }} aria-label="Copy coordinates" title="Copy coordinates">{copied === h.rank ? <CheckCircle2 className="h-4 w-4 text-neon" /> : <Copy className="h-4 w-4" />}</button>
            <a className="btn-ghost px-2 py-1" href={gmaps(h.lat, h.lon)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} aria-label="Open in Google Maps" title="Open in Google Maps"><ExternalLink className="h-4 w-4" /></a></div></td></tr>))}</tbody>
    </table></div>
  );
}

export default function AIAnalysis() {
  const nav = useLocation();
  const list = useFetch("/api/analysis/history?limit=100");
  const [sel, setSel] = useState(nav.state?.id ?? null), [hot, setHot] = useState(null), [th, setTh] = useState(null), [gfw, setGfw] = useState(null);
  const rerunAct = useAction(), gfwAct = useAction(), delAct = useAction();

  useEffect(() => { if (list.data && !list.data.some((x) => x.id === sel)) setSel(list.data[0]?.id ?? null); }, [list.data]);   // also recovers from a stale id
  const a = useFetch(sel ? `/api/analysis/${sel}` : null), ins = useFetch(sel ? `/api/analysis/${sel}/insights` : null);
  const cur = a.data?.id === sel ? a.data : null, info = ins.data?.id === sel ? ins.data : null;
  useEffect(() => { setHot(null); setGfw(null); gfwAct.setError(null); }, [sel]);
  useEffect(() => { if (cur) setTh(Object.fromEntries(TH_FIELDS.map(([k]) => [k, cur.thresholds[k]]))); }, [cur?.id]);

  const rerun = () => rerunAct.run(async () => {
    const r = await api.post("/api/analysis/detect", { bbox: cur.bbox, before_date: cur.before_date, after_date: cur.after_date, location_id: cur.location_id, place_name: cur.place_name, demo: cur.is_demo, thresholds: th });
    list.reload(); setSel(r.id); window.dispatchEvent(new Event("fw:alerts"));
  });
  const crossCheck = () => gfwAct.run(async () => setGfw(await api.get(`/api/forest/loss?bbox=${bboxStr(cur.bbox)}`)));
  const remove = () => { if (!confirm(`Delete analysis #${cur.id} (${cur.place_name}) and its alert?`)) return; delAct.run(async () => { await api.del(`/api/analysis/${cur.id}`); list.reload(); window.dispatchEvent(new Event("fw:alerts")); }); };
  const risk = info ? RISK[info.risk.level] : null;
  const chart = useMemo(() => info?.classes.map((c) => ({ n: c.label, v: +c.ha.toFixed(1), c: c.color })) ?? [], [info]);

  return (
    <Page title="AI forest analysis" subtitle="Explains one detection: how serious it is, how far to trust it, where the clearing is and what to do next. Rule-based NDVI and burn-index analysis; no neural network and no invented confidence score."
      actions={<Link className="btn-ghost" to="/detect"><ScanSearch className="h-4 w-4" />New detection</Link>}>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? <Skeleton className="h-40" /> : !list.data?.length ? <Empty>No analyses yet. <Link className="text-neon underline" to="/detect">Run a detection</Link> first and it will be explained here.</Empty> : <>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="min-w-64 max-w-xl flex-1"><label className="label" htmlFor="s">Analysis</label>
            <select id="s" className="input" value={sel || ""} onChange={(e) => setSel(+e.target.value)}>{list.data.map((x) => <option key={x.id} value={x.id}>#{x.id} · {x.place_name} · {x.before_date} → {x.after_date}{x.is_demo ? " · DEMO" : ""}</option>)}</select></div>
          {cur && <>
            <button className="btn-ghost" onClick={() => api.download(`/api/reports/pdf?analysis_id=${cur.id}`, `forestwatch_report_${cur.id}.pdf`).catch(rerunAct.setError)}><Download className="h-4 w-4" />PDF report</button>
            <button className="btn-ghost text-red-300" onClick={remove} disabled={delAct.busy} aria-label="Delete this analysis"><Trash2 className="h-4 w-4" />Delete</button></>}
        </div>
        <ErrorBox error={a.error || ins.error || rerunAct.error || delAct.error} onRetry={() => { a.reload(); ins.reload(); }} />

        {!cur || !info ? <div className="space-y-4"><Skeleton className="h-40" /><Skeleton className="h-96" /></div> : (
          <div className={`space-y-4 transition-opacity ${a.loading || ins.loading ? "opacity-60" : ""}`}>
            {cur.is_demo && <DemoBanner />}

            <section className={`glass border-2 p-5 ${risk.ring}`}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2"><Badge cls={`${risk.cls} !text-sm !px-3 !py-1`}>Risk: {info.risk.level}</Badge>
                    <Badge cls={SEV[cur.severity]}>{cur.severity === "NONE" ? "No alert" : `Alert band ${cur.severity}`}</Badge>
                    <Badge cls={info.reliability.level === "High" ? "bg-neon/15 text-neon" : info.reliability.level === "Medium" ? "bg-yellow-400/15 text-yellow-300" : "bg-red-500/20 text-red-300"}>Input reliability: {info.reliability.level}</Badge></div>
                  <h2 className="mt-3 text-xl font-bold md:text-2xl">{info.headline}</h2>
                  <p className="mt-1 text-xs text-white/50">{info.risk.basis}</p>
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
                  {[["Suspected loss", `${fmt(info.metrics.loss_ha)} ha`, "text-red-400"], ["Of forest", `${fmt(info.metrics.loss_pct, 2)} %`, "text-orange-300"],
                    ["Per year", info.metrics.annual_rate_ha == null ? "n/a" : `${fmt(info.metrics.annual_rate_ha)} ha`, "text-white"], ["Forest NDVI", `${fmt(info.metrics.ndvi_before, 2)} → ${fmt(info.metrics.ndvi_after, 2)}`, "text-white"]].map(([k, v, c]) =>
                    <div key={k}><dt className="text-xs text-white/50">{k}</dt><dd className={`font-display text-xl font-bold ${c}`}>{v}</dd></div>)}
                </dl>
              </div>
            </section>

            <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
              <Card title="Where and what changed"><ChangeViewer a={cur} ins={info} hot={hot} onHot={setHot} /></Card>
              <div className="space-y-4">
                <Card title="What the analysis found"><ul className="space-y-2.5 text-sm">
                  {info.findings.map((f, i) => { const [Ic, col] = LEVEL_ICON[f.level] || LEVEL_ICON.info; return <li key={i} className="flex gap-2"><Ic className={`mt-0.5 h-4 w-4 shrink-0 ${col}`} /><span className="text-white/80">{f.text}</span></li>; })}</ul></Card>
                <Card title="How far to trust it" right={<span className="text-xs text-white/45">{info.reliability.note}</span>}><ul className="space-y-2 text-sm">
                  {info.reliability.checks.map((c) => { const [Ic, col] = CHECK_ICON[c.status]; return <li key={c.label} className="flex gap-2"><Ic className={`mt-0.5 h-4 w-4 shrink-0 ${col}`} /><span><b className="font-semibold">{c.label}.</b> <span className="text-white/70">{c.detail}</span></span></li>; })}</ul></Card>
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              <Card title="Hotspots" right={info.patches.count > 0 && <span className="text-xs text-white/50">{info.patches.count} patch{info.patches.count === 1 ? "" : "es"} · largest {fmt(info.patches.largest_ha)} ha</span>}>
                <Hotspots list={info.hotspots} hot={hot} onHot={setHot} /></Card>
              <Card title="Area by class (ha)"><div className="h-52"><ResponsiveContainer><BarChart data={chart} layout="vertical" margin={{ left: 10 }}>
                <CartesianGrid stroke={chartTheme.grid} horizontal={false} /><XAxis type="number" stroke={chartTheme.axis} fontSize={11} /><YAxis type="category" dataKey="n" stroke={chartTheme.axis} fontSize={11} width={95} />
                <Tooltip contentStyle={chartTheme.tip} cursor={{ fill: "rgba(255,255,255,.05)" }} /><Bar dataKey="v" name="ha" radius={[0, 4, 4, 0]}>{chart.map((d) => <Cell key={d.n} fill={d.c} />)}</Bar></BarChart></ResponsiveContainer></div></Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Suggested next steps"><ol className="list-decimal space-y-2 pl-5 text-sm text-white/80">{info.recommendations.map((r, i) => <li key={i}>{r}</li>)}</ol></Card>
              <Card title="Loss in earlier analyses of this area">
                {info.history.length > 1 ? <div className="h-44"><ResponsiveContainer><LineChart data={info.history}>
                  <CartesianGrid stroke={chartTheme.grid} vertical={false} /><XAxis dataKey="after_date" stroke={chartTheme.axis} fontSize={10} /><YAxis stroke={chartTheme.axis} fontSize={11} />
                  <Tooltip contentStyle={chartTheme.tip} formatter={(v) => [`${fmt(v)} ha`, "Loss"]} labelFormatter={(l) => `Recent image ${l}`} />
                  <Line type="monotone" dataKey="loss_ha" stroke="#39ff88" strokeWidth={2} dot={(p) => <circle key={p.index} cx={p.cx} cy={p.cy} r={p.payload.current ? 6 : 3.5} fill={p.payload.current ? "#ef4444" : "#39ff88"} />} /></LineChart></ResponsiveContainer></div>
                  : <p className="text-sm text-white/55">This is the only analysis of this exact area so far. Run another date pair, or enable monitoring, to build a trend.</p>}
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Adjust thresholds and re-run">
                <details open={false}><summary className="cursor-pointer text-sm text-white/70">Show thresholds</summary>
                  <div className="mt-3 grid grid-cols-2 gap-2">{TH_FIELDS.map(([k, t]) => <div key={k}><label className="label" htmlFor={k}>{t}</label>
                    <input id={k} type="number" step="0.01" min="0" max="1" className="input" value={th?.[k] ?? ""} onChange={(e) => setTh({ ...th, [k]: parseFloat(e.target.value) })} /></div>)}</div>
                  <button className="btn mt-3" onClick={rerun} disabled={rerunAct.busy}>{rerunAct.busy ? "Re-running…" : "Re-run with these values"}</button>
                  <p className="mt-2 text-xs text-white/45">Creates a new analysis; the original stays in your history.</p></details>
                {rerunAct.busy && <div className="mt-3"><Spinner text="Fetching scenes and analysing…" /></div>}
              </Card>
              {!cur.is_demo && <Card title="Independent check: Global Forest Watch" right={<button className="btn-ghost" onClick={crossCheck} disabled={gfwAct.busy}>{gfwAct.busy ? "Loading…" : "Load tree-cover loss"}</button>}>
                <ErrorBox error={gfwAct.error} />
                {gfw ? <div className="h-44"><ResponsiveContainer><BarChart data={gfw.years}><CartesianGrid stroke={chartTheme.grid} vertical={false} /><XAxis dataKey="year" stroke={chartTheme.axis} fontSize={11} /><YAxis stroke={chartTheme.axis} fontSize={11} />
                  <Tooltip contentStyle={chartTheme.tip} /><Bar dataKey="loss_ha" name="Loss (ha)" fill="#a3e635" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
                  : !gfwAct.error && <p className="text-sm text-white/55">Annual tree-cover loss (UMD/Hansen) for this same box. It lags by months and is yearly, so it will not match a single date pair exactly.</p>}
              </Card>}
            </div>
          </div>)}
      </>}
    </Page>
  );
}
