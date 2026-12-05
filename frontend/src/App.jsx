import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Routes, Route, NavLink, Navigate, useLocation } from "react-router-dom";
import { ScanSearch, BrainCircuit, BellRing, BarChart3, MapPin, Trees, Menu, Loader2, ServerCrash, RotateCw } from "lucide-react";
import { api, connect, getHealth, hasAccessCode, setAccessCode, setAccessNeededHandler, IS_LOCAL } from "./api";
import { AuthCtx, useAuth } from "./auth";

// each page (and its charting / map code) loads only when first opened
const Detect = lazy(() => import("./pages/Detect.jsx"));
const AIAnalysis = lazy(() => import("./pages/AIAnalysis.jsx"));
const Alerts = lazy(() => import("./pages/Alerts.jsx"));
const Analytics = lazy(() => import("./pages/Analytics.jsx"));
const Locations = lazy(() => import("./pages/Locations.jsx"));

const NAV = [["/detect", "Deforestation detection", ScanSearch], ["/ai", "AI forest analysis", BrainCircuit], ["/alerts", "Alerts", BellRing],
  ["/analytics", "Analytics & reports", BarChart3], ["/locations", "Monitored locations", MapPin]];

const Splash = ({ text = "Loading…" }) => <div className="grid h-full min-h-[50vh] place-items-center"><div className="flex items-center gap-2 text-sm text-white/70"><Loader2 className="h-4 w-4 animate-spin" />{text}</div></div>;

function AccessGate({ onSubmit, rejected }) {
  const [code, setCode] = useState("");
  return (
    <div className="grid min-h-full place-items-center p-4">
      <form className="glass w-full max-w-sm space-y-3 p-6" onSubmit={(e) => { e.preventDefault(); if (code.trim()) onSubmit(code.trim()); }}>
        <div className="flex items-center gap-2"><Trees className="h-6 w-6 text-neon" /><h1 className="font-display text-xl font-bold">ForestWatch AI</h1></div>
        <p className="text-sm text-white/65">This deployment is protected. Enter the access code set by its owner.</p>
        <label className="label" htmlFor="ac">Access code</label>
        <input id="ac" className="input" type="password" autoFocus autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
        {rejected && <p role="alert" className="text-sm text-red-300">That code was not accepted.</p>}
        <button className="btn w-full" disabled={!code.trim()}>Continue</button>
      </form>
    </div>
  );
}

function BackendDown({ error, onRetry, busy }) {
  const db = error.tried?.some((t) => t.dbProblem);
  return (
    <div className="grid min-h-full place-items-center p-4">
      <div className="glass w-full max-w-xl p-6">
        <div className="flex items-center gap-3"><ServerCrash className="h-7 w-7 text-red-300" /><h1 className="text-xl font-bold">{db ? "The database isn’t ready" : error.stale ? "An old backend is still running" : IS_LOCAL ? "Can’t reach the ForestWatch backend" : "ForestWatch’s API isn’t responding"}</h1></div>
        <p className="mt-3 text-sm text-white/70">
          {db ? (IS_LOCAL ? "The backend is running but cannot use its database. Check DATABASE_URL in backend/.env." : "The API is running but cannot use its database. In the Vercel project check Settings → Environment Variables → DATABASE_URL, then redeploy.")
            : !IS_LOCAL ? "The site loaded but its API did not answer correctly. Open the Vercel project → Logs (or Deployments → Functions) to see the error."
            : error.stale ? "Something on port 8000 answered, but it is an older ForestWatch build. Close every old “ForestWatch Backend” window, then run START_FORESTWATCH.bat again."
            : "The website is open, but the server behind it is not answering correctly. Start it with START_FORESTWATCH.bat and keep its window open."}
        </p>
        <ul className="mt-4 space-y-1 rounded-lg bg-black/40 p-3 font-mono text-xs text-white/70">
          {error.tried?.map((t) => <li key={t.where}>{t.where}: {t.problem}</li>)}
        </ul>
        <p className="mt-3 text-xs text-white/50">A healthy API returns <code>{"{\"ok\": true}"}</code> at <code>/api/health</code>.{IS_LOCAL && " If another program uses port 8000, close it first."}</p>
        <button className="btn mt-4" onClick={onRetry} disabled={busy}><RotateCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />Try again</button>
      </div>
    </div>
  );
}

function Shell({ children, newAlerts }) {
  const { user } = useAuth(); const [open, setOpen] = useState(false); const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  return (
    <div className="flex h-full">
      {open && <div className="fixed inset-0 z-[1900] bg-black/60 md:hidden" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-[2000] w-64 transform border-r border-white/10 bg-canopy-950/95 p-4 backdrop-blur transition md:static md:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="mb-6 flex items-center gap-2 px-2"><Trees className="h-6 w-6 text-neon" /><span className="font-display text-lg font-bold">ForestWatch AI</span></div>
        <nav className="space-y-1" aria-label="Main">
          {NAV.map(([to, label, Icon]) => (
            <NavLink key={to} to={to} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${isActive ? "bg-neon/15 text-neon" : "text-white/70 hover:bg-white/5 hover:text-white"}`}>
              <Icon className="h-4 w-4" /><span className="flex-1">{label}</span>
              {to === "/alerts" && newAlerts > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white" aria-label={`${newAlerts} new alerts`}>{newAlerts > 99 ? "99+" : newAlerts}</span>}
            </NavLink>))}
        </nav>
        <div className="absolute inset-x-4 bottom-4 border-t border-white/10 pt-3">
          <div className="truncate px-2 text-sm font-medium">{user?.name}</div>
          <div className="truncate px-2 text-xs text-white/50">Saved on this computer</div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-[1500] flex items-center gap-2 border-b border-white/10 bg-char-900/90 p-3 backdrop-blur md:hidden">
          <button className="btn-ghost px-2" onClick={() => setOpen(!open)} aria-label="Toggle menu"><Menu className="h-5 w-5" /></button>
          <span className="font-display font-bold">ForestWatch AI</span>
        </div>
        <Suspense fallback={<Splash />}>{children}</Suspense>
      </main>
    </div>
  );
}

export default function App() {
  const [conn, setConn] = useState({ state: "checking", error: null });
  const [user, setUser] = useState(null), [newAlerts, setNewAlerts] = useState(0), [userError, setUserError] = useState(null), [needAccess, setNeedAccess] = useState(false), [rejected, setRejected] = useState(false);

  const check = useCallback(async () => {
    setConn((c) => ({ ...c, state: "checking" }));
    try { await connect(true); setConn({ state: "ok", error: null }); } catch (e) { setConn({ state: "down", error: e }); }
  }, []);
  useEffect(() => { check(); }, [check]);

  useEffect(() => { setAccessNeededHandler(() => setNeedAccess(true)); }, []);
  const loadUser = useCallback(() => {
    setUserError(null);
    api.get("/api/auth/me").then((u) => { setUser(u); setNeedAccess(false); setRejected(false); }).catch((e) => { if (e.status !== 401) setUserError(e); });
  }, []);
  useEffect(() => {
    if (conn.state !== "ok") return;
    if (getHealth()?.access_required && !hasAccessCode()) setNeedAccess(true); else loadUser();
  }, [conn.state, loadUser]);

  // unread-alert badge: refresh now, every minute, and whenever the Alerts page changes something
  const refreshBadge = useCallback(() => { if (user) api.get("/api/alerts/summary").then((s) => setNewAlerts(s.by_status.NEW)).catch(() => {}); }, [user]);
  useEffect(() => {
    refreshBadge();
    const t = setInterval(refreshBadge, 60000);
    window.addEventListener("fw:alerts", refreshBadge);
    return () => { clearInterval(t); window.removeEventListener("fw:alerts", refreshBadge); };
  }, [refreshBadge]);

  if (conn.state === "down") return <BackendDown error={conn.error} onRetry={check} busy={false} />;
  if (needAccess) return <AccessGate rejected={rejected} onSubmit={(c) => { setRejected(true); setAccessCode(c); loadUser(); }} />;
  if (userError) return <BackendDown error={{ tried: [{ where: "/api/auth/me", problem: userError.message }] }} onRetry={loadUser} busy={false} />;
  if (conn.state === "checking" || !user) return <Splash text="Connecting to ForestWatch…" />;
  return (
    <AuthCtx.Provider value={{ user, setUser }}>
      <Shell newAlerts={newAlerts}><Routes>
        <Route path="/detect" element={<Detect />} /><Route path="/ai" element={<AIAnalysis />} /><Route path="/alerts" element={<Alerts />} />
        <Route path="/analytics" element={<Analytics />} /><Route path="/locations" element={<Locations />} />
        <Route path="*" element={<Navigate to="/detect" replace />} />
      </Routes></Shell>
    </AuthCtx.Provider>
  );
}
