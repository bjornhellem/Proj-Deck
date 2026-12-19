// Company server sign-in (a one-time code sent to a work email) and the account dialog.
import { useState } from "react";
import { serverApi, serverInfo, setServerUser, type ServerInfo } from "./github";

type User = NonNullable<ServerInfo["user"]>;

export function SignIn({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const info = serverInfo();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };
  const request = () =>
    run(async () => {
      await serverApi("/api/auth/request", "POST", { email });
      setSent(true);
    });
  const verify = () =>
    run(async () => {
      const { user } = await serverApi<{ user: User }>("/api/auth/verify", "POST", { email, code });
      setServerUser(user);
      onSignedIn(user);
    });
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" data-testid="sign-in">
        <h3>Sign in</h3>
        {!sent ? (
          <>
            <p className="hint">Use your work email{info?.domains.length ? ` (${info.domains.map((d) => "@" + d).join(", ")})` : ""}. We'll send you a code.</p>
            <label className="field">
              <span>Work email</span>
              <input type="email" autoComplete="email" value={email} autoFocus onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && email && void request()} data-testid="sign-in-email" />
            </label>
          </>
        ) : (
          <>
            <p className="hint">We sent a 6-digit code to {email}. It's valid for 10 minutes.</p>
            <label className="field">
              <span>Code</span>
              <input inputMode="numeric" autoComplete="one-time-code" value={code} autoFocus maxLength={8} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && code && void verify()} data-testid="sign-in-code" />
            </label>
          </>
        )}
        {error && <p className="status bad">{error}</p>}
        <div className="row modal-actions">
          {sent && (
            <button onClick={() => (setSent(false), setCode(""))} disabled={busy}>
              Use another email
            </button>
          )}
          <span className="spacer" />
          {!sent ? (
            <button className="primary" disabled={busy || !email.includes("@")} onClick={() => void request()} data-testid="sign-in-send">
              {busy ? "Sending…" : "Send code"}
            </button>
          ) : (
            <button className="primary" disabled={busy || code.replace(/\D/g, "").length < 6} onClick={() => void verify()} data-testid="sign-in-verify">
              {busy ? "Checking…" : "Sign in"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Your profile: the name shown on your GitHub changes, and signing out. */
export function AccountDialog({ user, onClose, onChange }: { user: User; onClose: () => void; onChange: (u: User | null) => void }) {
  const info = serverInfo();
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      const { user: u } = await serverApi<{ user: User }>("/api/me", "PUT", { name });
      setServerUser(u);
      onChange(u);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const signOut = async () => {
    await serverApi("/api/auth/logout", "POST").catch(() => {});
    setServerUser(null);
    onChange(null);
    onClose();
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" data-testid="account">
        <h3>Your profile</h3>
        <p className="hint">
          Signed in as {user.email}. Presentations are stored in {info?.owner}/{info?.repo}/{info?.folder}; your name appears on every change you save.
        </p>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
        </label>
        {error && <p className="status bad">{error}</p>}
        <div className="row modal-actions">
          <button onClick={() => void signOut()}>Sign out</button>
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => void save()} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
