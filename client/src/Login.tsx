import { useEffect, useState } from "react";
import { api, type User } from "./api.ts";

export function Login({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api.users().then((r) => setUsers(r.users)).catch((e) => setError(e.message));
  }, []);

  const signIn = async (email: string) => {
    setBusy(email);
    setError(null);
    try {
      onSignedIn((await api.login(email)).user);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="login">
      <div className="card login-card">
        <h1><span className="logo" aria-hidden>▤</span> Ajaia Docs</h1>
        <p className="muted">
          Demo sign-in: choose an account. To try sharing, open a second browser or a private window and sign in as someone else.
        </p>
        <div className="user-pick">
          {users.map((u) => (
            <button key={u.id} className="user-option" onClick={() => signIn(u.email)} disabled={!!busy}>
              <span className="avatar lg" aria-hidden>{u.name[0]}</span>
              <span>
                <strong>{u.name}</strong>
                <span className="muted small">{u.email}</span>
              </span>
              {busy === u.email && <span className="muted small">Signing in…</span>}
            </button>
          ))}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
