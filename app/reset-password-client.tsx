"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../lib/supabase/client";

export default function ResetPasswordClient() {
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmPassword) {
      setNotice("The passwords do not match.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      router.replace("/");
      router.refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The password could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="eyebrow">Domain portfolio</div>
        <h1>Choose a new password</h1>
        <p className="sub">Open this page from the password reset email.</p>
        <form className="auth-form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="newPassword">New password</label>
            <input id="newPassword" className="control" type="password" autoComplete="new-password" minLength={8}
              required value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="confirmPassword">Confirm password</label>
            <input id="confirmPassword" className="control" type="password" autoComplete="new-password" minLength={8}
              required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
          </div>
          <button className="button primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Update password"}</button>
        </form>
        {notice && <p className="auth-notice" role="status" aria-live="polite">{notice}</p>}
      </section>
    </main>
  );
}
