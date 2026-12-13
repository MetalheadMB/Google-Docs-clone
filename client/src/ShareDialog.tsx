import { useEffect, useRef, useState } from "react";
import { api, type Doc, type User } from "./api.ts";

type ShareRole = "viewer" | "editor";

export function ShareDialog(props: { doc: Doc; currentUser: User; onClose: () => void; onChange: (d: Doc) => void }) {
  const { doc } = props;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ShareRole>("editor");
  const [people, setPeople] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    api.users().then((r) => setPeople(r.users)).catch(() => {});
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const run = async (fn: () => Promise<{ document: Doc }>) => {
    setBusy(true);
    setError(null);
    try {
      props.onChange((await fn()).document);
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = email.trim().toLowerCase();
    if (!target) return setError("Enter an email address.");
    if (!/^\S+@\S+\.\S+$/.test(target)) return setError("That doesn't look like an email address.");
    if (await run(() => api.share(doc.id, target, role))) setEmail("");
  };

  const shares = doc.shares ?? [];
  const suggestions = people.filter((p) => p.id !== doc.owner.id && !shares.some((s) => s.userId === p.id));

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <div className="modal-head">
          <h2 id="share-title">Share “{doc.title}”</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">✕</button>
        </div>

        <form className="share-form" onSubmit={submit}>
          <input
            ref={inputRef}
            type="email"
            list="share-people"
            placeholder="Add people by email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-label="Email to share with"
          />
          <datalist id="share-people">
            {suggestions.map((p) => (
              <option key={p.id} value={p.email}>{p.name}</option>
            ))}
          </datalist>
          <select value={role} onChange={(e) => setRole(e.target.value as ShareRole)} aria-label="Access level">
            <option value="editor">Can edit</option>
            <option value="viewer">Can view</option>
          </select>
          <button className="btn primary" disabled={busy}>Share</button>
        </form>
        {suggestions.length > 0 && (
          <p className="muted small">
            Demo accounts:{" "}
            {suggestions.map((p, i) => (
              <span key={p.id}>
                {i > 0 && ", "}
                <button type="button" className="link-btn" onClick={() => setEmail(p.email)}>{p.email}</button>
              </span>
            ))}
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}

        <h3>People with access</h3>
        <ul className="people">
          <li>
            <span className="avatar" aria-hidden>{doc.owner.name[0]}</span>
            <span className="person">
              <strong>{doc.owner.name}{doc.owner.id === props.currentUser.id ? " (you)" : ""}</strong>
              <span className="muted small">{doc.owner.email}</span>
            </span>
            <span className="muted small">Owner</span>
          </li>
          {shares.map((s) => (
            <li key={s.userId}>
              <span className="avatar" aria-hidden>{s.name[0]}</span>
              <span className="person">
                <strong>{s.name}</strong>
                <span className="muted small">{s.email}</span>
              </span>
              <select
                value={s.role}
                disabled={busy}
                onChange={(e) => run(() => api.updateShare(doc.id, s.userId, e.target.value as ShareRole))}
                aria-label={`Access for ${s.name}`}
              >
                <option value="editor">Can edit</option>
                <option value="viewer">Can view</option>
              </select>
              <button className="icon-btn danger" disabled={busy} onClick={() => run(() => api.unshare(doc.id, s.userId))} aria-label={`Remove ${s.name}`} title="Remove access">
                ✕
              </button>
            </li>
          ))}
        </ul>
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
