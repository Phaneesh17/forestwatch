import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCheck, Download, ExternalLink, RotateCcw, EyeOff, Search } from "lucide-react";
import { api } from "../api";
import { useFetch, useAction } from "../hooks";
import MapView from "../components/MapView.jsx";
import { Page, Card, Badge, SEV, Spinner, ErrorBox, Empty, DemoBanner, Img, Skeleton, Stat, alertId, gmaps, fmt } from "../components/Ui.jsx";

const TABS = [["NEW", "Open"], ["REVIEWED", "Reviewed"], ["DISMISSED", "Dismissed"], ["", "All"]];
const SORTS = { newest: ["Newest first", (a, b) => b.id - a.id], largest: ["Largest loss", (a, b) => b.loss_ha - a.loss_ha], severity: ["Most severe", (a, b) => ORDER[b.severity] - ORDER[a.severity] || b.loss_ha - a.loss_ha] };
const ORDER = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
const STATUS_CLS = { NEW: "bg-neon/15 text-neon", REVIEWED: "bg-white/10 text-white/70", DISMISSED: "bg-white/5 text-white/40" };
const refreshBadge = () => window.dispatchEvent(new Event("fw:alerts"));

export default function Alerts() {
  const [tab, setTab] = useState("NEW"), [sev, setSev] = useState(""), [locId, setLocId] = useState(""), [text, setText] = useState(""), [sort, setSort] = useState("newest"), [sel, setSel] = useState(null);
  const qs = new URLSearchParams(Object.entries({ status: tab, severity: sev, location_id: locId }).filter(([, v]) => v)).toString();
  const rows = useFetch(`/api/alerts?${qs}`), sum = useFetch("/api/alerts/summary"), locs = useFetch("/api/locations"), detail = useFetch(sel ? `/api/alerts/${sel}` : null);
  const act = useAction();

  const view = useMemo(() => {
    const t = text.trim().toLowerCase();
    return (rows.data || []).filter((a) => !t || a.location_name.toLowerCase().includes(t) || alertId(a.id).toLowerCase().includes(t.replace(/\s/g, ""))).sort(SORTS[sort][1]);
  }, [rows.data, text, sort]);
  useEffect(() => { if (rows.data && !view.some((a) => a.id === sel)) setSel(view[0]?.id ?? null); }, [view, rows.data]);

  const points = useMemo(() => view.map((a) => ({ id: a.id, lat: a.lat, lon: a.lon, severity: a.severity, loss_ha: a.loss_ha, name: a.location_name, demo: a.is_demo })), [view]);
  const cur = view.find((a) => a.id === sel), focus = useMemo(() => (cur ? [cur.lon - 0.04, cur.lat - 0.04, cur.lon + 0.04, cur.lat + 0.04] : null), [sel]);
  const d = detail.data?.id === sel ? detail.data : null;
  const counts = sum.data?.by_status || {}, open = sum.data?.open_by_severity || {};

  const refresh = () => { rows.reload(); sum.reload(); detail.reload(); refreshBadge(); };
  const setStatus = (id, status) => act.run(async () => { await api.put(`/api/alerts/${id}/status`, { status }); refresh(); });
  const reviewAll = () => act.run(async () => { await api.post("/api/alerts/review-all", { ids: view.filter((a) => a.status === "NEW").map((a) => a.id) }); refresh(); });
  const exportCsv = () => {
    const head = ["id", "location", "detected", "loss_ha", "severity", "status", "lat", "lon", "demo"];
    const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [head.join(","), ...view.map((a) => [alertId(a.id), q(a.location_name), a.detection_date, a.loss_ha.toFixed(2), a.severity, a.status, a.lat.toFixed(5), a.lon.toFixed(5), a.is_demo].join(","))].join("\n");
    const el = document.createElement("a"); el.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv" })); el.download = "forestwatch_alerts.csv"; el.click(); setTimeout(() => URL.revokeObjectURL(el.href), 2000);
  };
  const openCount = view.filter((a) => a.status === "NEW").length;

  return (
    <Page title="Deforestation alerts" subtitle="An alert is raised when suspected loss in one analysis passes your minimum. Each alert points at its largest clearing. Re-running the same area and date updates the alert instead of duplicating it.">
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Open alerts" value={counts.NEW ?? "–"} tone={counts.NEW ? "text-orange-400" : "text-neon"} note={sum.data ? `${fmt(sum.data.open_loss_ha, 0)} ha suspected loss` : ""} />
        <Stat label="Critical + high (open)" value={sum.data ? (open.CRITICAL || 0) + (open.HIGH || 0) : "–"} tone="text-red-400" note={sum.data ? `${open.CRITICAL || 0} critical · ${open.HIGH || 0} high` : ""} />
        <Stat label="Reviewed" value={counts.REVIEWED ?? "–"} tone="text-white" />
        <Stat label="Dismissed" value={counts.DISMISSED ?? "–"} tone="text-white/60" note="Likely false positives" />
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="inline-flex rounded-lg border border-white/15 p-0.5 text-sm" role="tablist" aria-label="Alert status">
          {TABS.map(([v, t]) => <button key={t} role="tab" aria-selected={tab === v} onClick={() => setTab(v)} className={`rounded-md px-3 py-1.5 ${tab === v ? "bg-neon text-canopy-950" : "text-white/70 hover:text-white"}`}>{t}{v && counts[v] != null ? ` · ${counts[v]}` : ""}</button>)}
        </div>
        <div className="relative"><Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" /><input className="input w-48 pl-8" placeholder="Search location or ID" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search alerts" /></div>
        <select className="input w-36" value={sev} onChange={(e) => setSev(e.target.value)} aria-label="Severity"><option value="">All severities</option>{["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((s) => <option key={s}>{s}</option>)}</select>
        <select className="input w-44" value={locId} onChange={(e) => setLocId(e.target.value)} aria-label="Location"><option value="">All locations</option>{(locs.data || []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        <select className="input w-40" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{Object.entries(SORTS).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</select>
        <div className="ml-auto flex gap-2">
          <button className="btn-ghost" onClick={reviewAll} disabled={!openCount || act.busy}><CheckCheck className="h-4 w-4" />Mark {openCount || ""} reviewed</button>
          <button className="btn-ghost" onClick={exportCsv} disabled={!view.length}><Download className="h-4 w-4" />CSV</button>
        </div>
      </div>
      <ErrorBox error={rows.error || act.error} onRetry={rows.reload} />

      <div className="grid gap-4 xl:grid-cols-[1.25fr_1fr]">
        <Card className="!p-0">{!rows.data ? <div className="p-4"><Spinner text="Loading alerts…" /></div> : !view.length ?
          <div className="p-4"><Empty>{tab === "NEW" && !text && !sev && !locId ? "No open alerts. They appear after a detection finds more loss than your minimum." : "No alerts match these filters."}</Empty></div> :
          <div className="max-h-[640px] overflow-auto"><table className="w-full">
            <thead className="sticky top-0 bg-char-800"><tr><th className="th">ID</th><th className="th">Location</th><th className="th">Detected</th><th className="th">Loss</th><th className="th">Severity</th><th className="th">Status</th></tr></thead>
            <tbody>{view.map((a) => (
              <tr key={a.id} onClick={() => setSel(a.id)} className={`cursor-pointer border-t border-white/5 ${sel === a.id ? "bg-neon/10" : "hover:bg-white/5"} ${a.status !== "NEW" ? "text-white/60" : ""}`}>
                <td className="td font-mono text-xs">{alertId(a.id)}</td>
                <td className="td">{a.location_name}{a.is_demo && <Badge className="ml-2" cls="bg-yellow-400/15 text-yellow-300">demo</Badge>}</td>
                <td className="td whitespace-nowrap">{a.detection_date}</td><td className="td whitespace-nowrap">{fmt(a.loss_ha)} ha</td>
                <td className="td"><Badge cls={SEV[a.severity]}>{a.severity}</Badge></td><td className="td"><Badge cls={STATUS_CLS[a.status]}>{a.status}</Badge></td></tr>))}</tbody></table></div>}
        </Card>

        <div className="space-y-4">
          <MapView tools={false} height={300} focus={focus} points={points} selected={sel} onPointClick={setSel} />
          {cur && <Card title={`${alertId(cur.id)} · ${cur.location_name}`} right={<div className="flex gap-1"><Badge cls={SEV[cur.severity]}>{cur.severity}</Badge><Badge cls={STATUS_CLS[cur.status]}>{cur.status}</Badge></div>}>
            {!d ? (detail.error ? <ErrorBox error={detail.error} onRetry={detail.reload} /> : <Skeleton className="h-48" />) : <div className="space-y-3">
              {d.is_demo && <DemoBanner />}
              <Img src={d.analysis.images.comparison} alt="Before and after comparison" className="w-full rounded-lg" />
              <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                {[["Suspected loss", `${fmt(d.loss_ha)} ha`], ["Of forest", `${fmt(d.analysis.loss_pct_of_forest, 2)} %`], ["Compared", `${d.analysis.before_date} → ${d.analysis.after_date}`], ["Alert raised", d.created_at?.slice(0, 10)]].map(([k, v]) =>
                  <div key={k}><dt className="text-xs text-white/50">{k}</dt><dd>{v}</dd></div>)}</dl>
              {d.hotspots.length > 0 && <div><div className="mb-1 text-xs text-white/50">Largest clearings</div><ul className="space-y-1 text-sm">{d.hotspots.map((h) => (
                <li key={h.rank} className="flex items-center justify-between gap-2"><span>#{h.rank} · {fmt(h.ha)} ha <span className="font-mono text-xs text-white/50">{h.lat.toFixed(4)}, {h.lon.toFixed(4)}</span></span>
                  <a className="text-neon" href={gmaps(h.lat, h.lon)} target="_blank" rel="noreferrer" aria-label={`Open hotspot ${h.rank} in Google Maps`}><ExternalLink className="h-4 w-4" /></a></li>))}</ul></div>}
              <div className="flex flex-wrap gap-2 pt-1">
                {cur.status === "NEW" ? <>
                  <button className="btn" onClick={() => setStatus(cur.id, "REVIEWED")} disabled={act.busy}><CheckCheck className="h-4 w-4" />Mark reviewed</button>
                  <button className="btn-ghost" onClick={() => setStatus(cur.id, "DISMISSED")} disabled={act.busy}><EyeOff className="h-4 w-4" />Dismiss</button></>
                  : <button className="btn-ghost" onClick={() => setStatus(cur.id, "NEW")} disabled={act.busy}><RotateCcw className="h-4 w-4" />Reopen</button>}
                <Link className="btn-ghost" to="/ai" state={{ id: cur.analysis_id }}>Full analysis</Link>
              </div></div>}
          </Card>}
        </div>
      </div>
    </Page>
  );
}
