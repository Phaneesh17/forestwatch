import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, FileText, ArrowUpDown } from "lucide-react";
import { api } from "../api";
import { useFetch, useAction } from "../hooks";
import { Page, Card, Stat, Skeleton, ErrorBox, Empty, Badge, SourceToggle, SEV, chartTheme, fmt } from "../components/Ui.jsx";

const SEV_COLOR = { CRITICAL: "#ef4444", HIGH: "#fb923c", MEDIUM: "#facc15", LOW: "#38bdf8" };
const C = { loss: "#ef4444", unc: "#facc15", fire: "#f97316" };
const Chart = ({ data, children, h = "h-64" }) => data?.length ? <div className={h}><ResponsiveContainer>{children}</ResponsiveContainer></div> : <Empty>No data for these filters yet.</Empty>;
const grid = <CartesianGrid stroke={chartTheme.grid} vertical={false} />;
const tip = <Tooltip contentStyle={chartTheme.tip} cursor={{ fill: "rgba(255,255,255,.05)" }} />;
const COLS = { id: "ID", place: "Place", after_date: "Recent image", loss_ha: "Loss (ha)", loss_pct: "% of forest", fire_ha: "Fire (ha)" };

export default function Analytics() {
  const [src, setSrc] = useState("all"), [from, setFrom] = useState(""), [to, setTo] = useState(""), [unique, setUnique] = useState(true);
  const [sort, setSort] = useState({ k: "id", dir: -1 }), [more, setMore] = useState(false), [pick, setPick] = useState("");
  const qs = new URLSearchParams({ source: src, unique, ...(from && { date_from: from }), ...(to && { date_to: to }) }).toString();
  const s = useFetch(`/api/analytics/summary?${qs}`), act = useAction();
  const d = s.data, k = d?.kpis;

  const log = useMemo(() => [...(d?.log || [])].sort((a, b) => (a[sort.k] > b[sort.k] ? 1 : a[sort.k] < b[sort.k] ? -1 : 0) * sort.dir), [d, sort]);
  const chosen = pick || log[0]?.id || "";
  const dl = (path, name) => act.run(() => api.download(path, name));
  const th = (key) => <th className="th"><button className="inline-flex items-center gap-1 hover:text-white" onClick={() => setSort({ k: key, dir: sort.k === key ? -sort.dir : -1 })}>{COLS[key]}<ArrowUpDown className="h-3 w-3" /></button></th>;
  const filtered = from || to || src !== "all";

  return (
    <Page title="Analytics and reports" subtitle="Totals come from saved analyses. By default each area is counted once, using its latest analysis, so repeated or overlapping runs do not inflate the numbers."
      actions={<SourceToggle value={src} onChange={setSrc} />}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div><label className="label" htmlFor="f">Recent image from</label><input id="f" type="date" className="input w-40" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="label" htmlFor="t">to</label><input id="t" type="date" className="input w-40" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></div>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} />Count each area once (latest analysis)</label>
        {filtered && <button className="btn-ghost" onClick={() => { setFrom(""); setTo(""); setSrc("all"); }}>Reset filters</button>}
      </div>
      <ErrorBox error={s.error} onRetry={s.reload} />
      {!d ? <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-28 lg:col-span-2" /><Skeleton className="h-72" /><Skeleton className="h-72" /></div> : <div className={`space-y-4 transition-opacity ${s.loading ? "opacity-60" : ""}`}>
        {k.demo_count > 0 && src !== "real" && <p className="rounded-lg bg-yellow-400/10 p-2 text-sm text-yellow-200">{k.demo_count} of {k.analyses} analyses use synthetic demo data. Choose “Real imagery” to leave them out.</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <Stat label="Analyses" value={k.analyses} tone="text-white" note={`${k.areas} area${k.areas === 1 ? "" : "s"}`} />
          <Stat label="Suspected loss" value={fmt(k.loss_ha, 0)} unit="ha" tone="text-red-400" />
          <Stat label="Loss of forest" value={k.loss_pct == null ? "n/a" : fmt(k.loss_pct, 2)} unit={k.loss_pct == null ? "" : "%"} tone="text-orange-300" />
          <Stat label="Forest analysed" value={fmt(k.forest_ha, 0)} unit="ha" note={k.forest_cover_pct == null ? "" : `${fmt(k.forest_cover_pct)}% of analysed area`} />
          <Stat label="Fire scar" value={fmt(k.fire_ha, 0)} unit="ha" tone="text-orange-400" />
          <Stat label="Open alerts" value={k.alerts_open} tone={k.alerts_open ? "text-orange-400" : "text-neon"} note={`${k.alerts_total} in total`} />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Monthly change (ha)"><Chart data={d.monthly}><BarChart data={d.monthly}>{grid}{tip}<XAxis dataKey="month" stroke={chartTheme.axis} fontSize={11} /><YAxis stroke={chartTheme.axis} fontSize={11} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="loss_ha" name="Suspected loss" stackId="a" fill={C.loss} /><Bar dataKey="uncertain_ha" name="Uncertain" stackId="a" fill={C.unc} /><Bar dataKey="fire_ha" name="Fire" stackId="a" fill={C.fire} radius={[4, 4, 0, 0]} /></BarChart></Chart></Card>
          <Card title="Yearly suspected loss (ha)"><Chart data={d.yearly}><BarChart data={d.yearly}>{grid}{tip}<XAxis dataKey="year" stroke={chartTheme.axis} fontSize={11} /><YAxis stroke={chartTheme.axis} fontSize={11} /><Bar dataKey="loss_ha" name="Loss (ha)" fill="#a3e635" radius={[4, 4, 0, 0]} /></BarChart></Chart></Card>
          <Card title="Most affected areas (ha)"><Chart data={d.by_area}><BarChart data={d.by_area} layout="vertical" margin={{ left: 20 }}><CartesianGrid stroke={chartTheme.grid} horizontal={false} />{tip}<XAxis type="number" stroke={chartTheme.axis} fontSize={11} />
            <YAxis type="category" dataKey="area" width={110} stroke={chartTheme.axis} fontSize={10} tickFormatter={(v) => (v.length > 16 ? v.slice(0, 15) + "…" : v)} /><Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="loss_ha" name="Loss" stackId="a" fill={C.loss} /><Bar dataKey="uncertain_ha" name="Uncertain" stackId="a" fill={C.unc} /><Bar dataKey="fire_ha" name="Fire" stackId="a" fill={C.fire} /></BarChart></Chart></Card>
          <div className="grid gap-4 sm:grid-cols-2">
            <Card title="Alerts by severity"><Chart data={d.severity} h="h-56"><PieChart><Tooltip contentStyle={chartTheme.tip} /><Pie data={d.severity} dataKey="count" nameKey="severity" innerRadius={42} outerRadius={78} paddingAngle={2} label={(e) => e.count}>
              {d.severity.map((x) => <Cell key={x.severity} fill={SEV_COLOR[x.severity]} />)}</Pie><Legend wrapperStyle={{ fontSize: 12 }} /></PieChart></Chart></Card>
            <Card title="Forest cover by area (%)"><Chart data={d.forest_by_area} h="h-56"><BarChart data={d.forest_by_area} layout="vertical" margin={{ left: 10 }}><CartesianGrid stroke={chartTheme.grid} horizontal={false} />{tip}
              <XAxis type="number" domain={[0, 100]} stroke={chartTheme.axis} fontSize={11} /><YAxis type="category" dataKey="area" width={80} stroke={chartTheme.axis} fontSize={10} tickFormatter={(v) => (v.length > 11 ? v.slice(0, 10) + "…" : v)} />
              <Bar dataKey="forest_pct" name="Forest %" fill="#22c55e" radius={[0, 4, 4, 0]} /></BarChart></Chart></Card>
          </div>
        </div>

        <Card title="Analysis log" right={<span className="text-xs text-white/45">{log.length} analyses{log.length >= 300 ? " (latest 300)" : ""}</span>}>
          {!log.length ? <Empty>No analyses for these filters. <Link className="text-neon underline" to="/detect">Run a detection</Link>.</Empty> : <>
            <div className="overflow-x-auto"><table className="w-full">
              <thead><tr>{th("id")}{th("place")}{th("after_date")}{th("loss_ha")}{th("loss_pct")}{th("fire_ha")}<th className="th">Severity</th><th className="th" /></tr></thead>
              <tbody>{(more ? log : log.slice(0, 10)).map((r) => (
                <tr key={r.id} className="border-t border-white/5">
                  <td className="td font-mono text-xs">#{r.id}</td><td className="td">{r.place}{r.is_demo && <Badge className="ml-2" cls="bg-yellow-400/15 text-yellow-300">demo</Badge>}</td>
                  <td className="td whitespace-nowrap">{r.before_date} → {r.after_date}</td><td className="td">{fmt(r.loss_ha)}</td><td className="td">{fmt(r.loss_pct, 2)}</td><td className="td">{fmt(r.fire_ha)}</td>
                  <td className="td"><Badge cls={SEV[r.severity]}>{r.severity}</Badge></td>
                  <td className="td"><div className="flex gap-1"><Link className="btn-ghost px-2 py-1 text-xs" to="/ai" state={{ id: r.id }}>Open</Link>
                    <button className="btn-ghost px-2 py-1" aria-label={`PDF for analysis ${r.id}`} onClick={() => dl(`/api/reports/pdf?analysis_id=${r.id}`, `forestwatch_report_${r.id}.pdf`)}><FileText className="h-4 w-4" /></button></div></td></tr>))}</tbody></table></div>
            {log.length > 10 && <button className="btn-ghost mt-3" onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show all ${log.length}`}</button>}</>}
        </Card>

        <Card title="Reports">
          <ErrorBox error={act.error} />
          <div className="flex flex-wrap items-end gap-3">
            <button className="btn" disabled={act.busy || !k.analyses} onClick={() => dl(`/api/reports/summary-pdf?${qs}`, "forestwatch_summary.pdf")}><FileText className="h-4 w-4" />Summary report (PDF)</button>
            <button className="btn-ghost" disabled={act.busy || !k.analyses} onClick={() => dl(`/api/reports/csv?${new URLSearchParams({ source: src, ...(from && { date_from: from }), ...(to && { date_to: to }) })}`, "forestwatch_analyses.csv")}><Download className="h-4 w-4" />Data export (CSV)</button>
            <div className="ml-auto flex flex-wrap items-end gap-2"><div><label className="label" htmlFor="pk">Single analysis report</label>
              <select id="pk" className="input min-w-64" value={chosen} onChange={(e) => setPick(e.target.value)}>{log.map((h) => <option key={h.id} value={h.id}>#{h.id} · {h.place} · {h.after_date}{h.is_demo ? " · DEMO" : ""}</option>)}</select></div>
              <button className="btn-ghost" disabled={!chosen || act.busy} onClick={() => dl(`/api/reports/pdf?analysis_id=${chosen}`, `forestwatch_report_${chosen}.pdf`)}><FileText className="h-4 w-4" />PDF</button>
              <button className="btn-ghost" disabled={!chosen || act.busy} onClick={() => dl(`/api/analysis/${chosen}/image/comparison`, `comparison_${chosen}.png`)}><Download className="h-4 w-4" />Image</button></div>
          </div>
          <p className="mt-3 text-xs text-white/45">The summary report and the charts use the filters above. The CSV lists every analysis in the date range, including repeats.</p>
        </Card>
      </div>}
    </Page>
  );
}
