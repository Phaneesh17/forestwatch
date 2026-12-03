import { useState } from "react";
import { Trees } from "lucide-react";
import { api, setToken } from "../api.js";

export default function Login({ onAuthed }) {
  const [mode, setMode] = useState("login");
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const body = mode === "login" ? { email: f.email, password: f.password } : f;
      const r = await api.post(`/api/auth/${mode === "login" ? "login" : "register"}`, body);
      setToken(r.token);
      onAuthed(r.user);
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <form onSubmit={submit} className="glass w-full max-w-sm space-y-4 p-6">
        <div className="flex items-center gap-2"><Trees className="h-6 w-6 text-neon" /><h1 className="text-xl font-bold">ForestWatch AI</h1></div>
        <p className="text-sm text-white/60">{mode === "login" ? "Sign in to your workspace." : "Create an account to start monitoring forests."}</p>
        {mode === "register" && (
          <div><label className="label" htmlFor="name">Name</label><input id="name" className="input" required maxLength={120} value={f.name} onChange={set("name")} autoComplete="name" /></div>
        )}
        <div><label className="label" htmlFor="email">Email</label><input id="email" type="email" className="input" required value={f.email} onChange={set("email")} autoComplete="email" /></div>
        <div><label className="label" htmlFor="pw">Password {mode === "register" && "(8+ characters)"}</label>
          <input id="pw" type="password" className="input" required minLength={mode === "register" ? 8 : 1} maxLength={72} value={f.password} onChange={set("password")} autoComplete={mode === "login" ? "current-password" : "new-password"} /></div>
        {err && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 p-2 text-sm text-red-300">{err}</p>}
        <button className="btn w-full" disabled={busy}>{busy ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}</button>
        <button type="button" className="w-full text-center text-sm text-white/60 hover:text-white" onClick={() => { setMode(mode === "login" ? "register" : "login"); setErr(""); }}>
          {mode === "login" ? "No account? Register" : "Have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
