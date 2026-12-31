"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../lib/supabase/client";

type AuthMode = "login" | "signup" | "recovery";

export default function AuthPanel({ configured, authError = false }: { configured: boolean; authError?: boolean }) {
  const router = useRouter();
  const [supabase] = useState(() => configured ? createClient() : null);
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(authError ? "That email link is invalid or expired. Request a new one and try again." : "");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        router.replace("/");
        router.refresh();
      } else if (mode === "signup") {
        const redirectTo = new URL("/auth/confirm?next=/", window.location.origin).toString();
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: redirectTo },
        });
        if (error) throw error;
        if (data.session) {
          router.replace("/");
          router.refresh();
        } else {
          setNotice("Check your email and confirm your address before signing in.");
        }
      } else {
        const redirectTo = new URL("/auth/confirm?next=/reset-password", window.location.origin).toString();
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) throw error;
        setNotice("If an account exists for that address, a password reset link is on its way.");
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The account request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  if (!configured) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="eyebrow">Domain portfolio</div>
          <h1>Connect Supabase</h1>
          <p>Set <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> in your local environment, then restart the app.</p>
        </section>
      </main>
    );
  }

  const title = mode === "login" ? "Welcome back" : mode === "signup" ? "Create your account" : "Reset your password";

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="eyebrow">Domain portfolio</div>
        <h1>{title}</h1>
        <p className="sub">Your portfolio is private to your account.</p>
        <form className="auth-form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="authEmail">Email</label>
            <input id="authEmail" className="control" type="email" autoComplete="email" required
              value={email} onChange={(event) => setEmail(event.target.value)} />
          </div>
          {mode !== "recovery" && <div className="field">
            <label htmlFor="authPassword">Password</label>
            <input id="authPassword" className="control" type="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>}
          <button className="button primary" type="submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "login" ? "Log in" : mode === "signup" ? "Sign up" : "Send reset link"}
          </button>
        </form>
        {notice && <p className="auth-notice" role="status" aria-live="polite">{notice}</p>}
        <div className="auth-links">
          {mode !== "login" && <button type="button" onClick={() => { setMode("login"); setNotice(""); }}>Log in</button>}
          {mode !== "signup" && <button type="button" onClick={() => { setMode("signup"); setNotice(""); }}>Create account</button>}
          {mode !== "recovery" && <button type="button" onClick={() => { setMode("recovery"); setNotice(""); }}>Forgot password?</button>}
        </div>
      </section>
    </main>
  );
}
