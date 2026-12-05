// All calls go through the backend; no third-party key ever exists in the browser.
//
// Before the first real request the client checks /api/health and confirms it is talking to a ForestWatch
// backend of the right version. If the dev proxy is not applied it also tries the backend directly. This turns
// the old vague "Request failed (404)" (a wrong server, a stale backend or a missing proxy) into one clear screen.
const REQUIRED_API = 3;
const ENV_BASE = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");
// Locally the page may be served without the dev proxy, so the backend is also tried directly. On a hosted site the API is always same-origin.
export const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]", ""].includes(window.location.hostname);
const CANDIDATES = ENV_BASE ? [ENV_BASE] : IS_LOCAL ? ["", "http://127.0.0.1:8000", "http://localhost:8000"] : [""];

// Optional shared access code (only when the server sets ACCESS_CODE).
let accessCode = localStorage.getItem("fw_access") || "";
export const hasAccessCode = () => !!accessCode;
export const setAccessCode = (c) => { accessCode = c; c ? localStorage.setItem("fw_access", c) : localStorage.removeItem("fw_access"); };
let onAccessNeeded = () => {};
export const setAccessNeededHandler = (f) => { onAccessNeeded = f; };

localStorage.removeItem("fw_token");   // left over from when the app had a sign-in

export class ApiError extends Error {
  constructor(message, status = 0, extra = {}) { super(message); this.name = "ApiError"; this.status = status; Object.assign(this, extra); }
}

// ---------- connection ----------
let base = null, connecting = null;

function timed(signal, ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(new DOMException("Timed out", "TimeoutError")), ms);
  if (signal) signal.aborted ? c.abort() : signal.addEventListener("abort", () => c.abort(), { once: true });
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function probe(candidate) {
  const t = timed(null, 4000);
  const where = `${candidate || window.location.origin}/api/health`;
  try {
    const res = await fetch(`${candidate}/api/health`, { signal: t.signal, cache: "no-store" });
    const type = res.headers.get("content-type") || "";
    if (!res.ok) return { where, problem: `answered ${res.status}, which is not the ForestWatch API` };
    if (!type.includes("json")) return { where, problem: "answered with a web page instead of the API" };
    const j = await res.json();
    if (j.ok !== true) return { where, problem: j.message || "answered, but the database is not healthy", dbProblem: true };
    if ((j.api || 1) < REQUIRED_API) return { where, problem: "is an OLD ForestWatch backend that is still running", stale: true };
    return { where, ok: true, candidate, health: j };
  } catch {
    return { where, problem: "did not answer (not running, or blocked)" };
  } finally { t.done(); }
}

let health = null;
export const getHealth = () => health;

export function connect(force = false) {
  if (base !== null && !force) return Promise.resolve();
  if (connecting && !force) return connecting;
  connecting = (async () => {
    const saved = sessionStorage.getItem("fw_base");
    const order = saved !== null && !ENV_BASE ? [saved, ...CANDIDATES.filter((c) => c !== saved)] : CANDIDATES;
    const tried = [];
    for (const c of order) {
      const r = await probe(c);
      if (r.ok) { base = c; health = r.health; sessionStorage.setItem("fw_base", c); return r.health; }
      tried.push(r);
    }
    throw new ApiError("ForestWatch backend is not reachable.", 0, { tried, stale: tried.some((t) => t.stale) });
  })();
  connecting.catch(() => { connecting = null; });
  return connecting;
}

// ---------- requests ----------
async function req(method, path, body, { raw = false, signal, timeout = 60000 } = {}) {
  await connect();
  const t = timed(signal, timeout);
  let res;
  try {
    res = await fetch(base + path, {
      method, signal: t.signal,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(accessCode ? { "X-Access-Code": accessCode } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (signal?.aborted) throw e;                                  // the caller cancelled: not an error to show
    if (e?.name === "AbortError" || e?.name === "TimeoutError") throw new ApiError("The request took too long. Try again, or choose a smaller area.");
    base = null; connecting = null;                                // re-check the connection next time
    throw new ApiError("Lost contact with the ForestWatch backend. Check that it is still running.");
  } finally { t.done(); }
  if (res.status === 401) { setAccessCode(""); onAccessNeeded(); throw new ApiError("Access code required.", 401); }
  if (!res.ok) {
    let d = {};
    try { d = await res.json(); } catch { /* not JSON */ }
    const detail = Array.isArray(d.detail) ? d.detail.map((x) => x.msg).join("; ") : d.detail;
    const routeMissing = res.status === 404 && (!detail || detail === "Not Found");   // no such endpoint: a stale or foreign server
    if (routeMissing) { base = null; connecting = null; }                              // verify the connection again next time
    throw new ApiError(routeMissing ? "The running backend does not support this feature. Close every old ForestWatch backend window and start it again."
      : detail || (res.status === 504 || res.status === 502 ? "The server ran out of time. Hosted deployments have a time limit per request: try a smaller area or fewer days in the search window, then run it again."
      : `Something went wrong (${res.status}).`), res.status, { providerError: !!d.provider_error });
  }
  if (res.status === 204) return null;
  return raw ? res.blob() : res.json();
}

export const api = {
  get: (p, o) => req("GET", p, null, o),
  post: (p, b, o) => req("POST", p, b ?? {}, { timeout: 130000, ...o }),
  put: (p, b, o) => req("PUT", p, b ?? {}, o),
  del: (p, o) => req("DELETE", p, null, o),
  blob: (p, o) => req("GET", p, null, { raw: true, ...o }),
  async download(path, filename) {
    const b = await req("GET", path, null, { raw: true, timeout: 120000 });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
};

// ---------- authenticated images, cached so toggling views never refetches ----------
const blobs = new Map();
export function blobUrl(path) {
  if (blobs.has(path)) { const p = blobs.get(path); blobs.delete(path); blobs.set(path, p); return p; }   // keep most-recent last
  const p = api.blob(path).then((b) => URL.createObjectURL(b));
  p.catch(() => blobs.delete(path));
  blobs.set(path, p);
  if (blobs.size > 60) { const k = blobs.keys().next().value, old = blobs.get(k); blobs.delete(k); old.then((u) => setTimeout(() => URL.revokeObjectURL(u), 30000)).catch(() => {}); }
  return p;
}
export function clearBlobs() { blobs.forEach((p) => p.then((u) => URL.revokeObjectURL(u)).catch(() => {})); blobs.clear(); }

export const bboxStr = (b) => b.map((x) => x.toFixed(6)).join(",");
export const bboxAreaHa = ([w, s, e, n]) => (e - w) * 111320 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 110574 / 1e4;
export const MAX_AREA_HA = 100000;
