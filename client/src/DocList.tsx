import { useEffect, useRef, useState } from "react";
import { api, timeAgo, UPLOAD_ACCEPT, UPLOAD_HINT, type DocSummary, type User } from "./api.ts";
import { navigate } from "./App.tsx";

export function DocList({ user }: { user: User }) {
  const [docs, setDocs] = useState<{ owned: DocSummary[]; shared: DocSummary[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"create" | "import" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = () =>
    api.listDocs().then(setDocs).catch((e) => setError(e.message));

  useEffect(() => {
    load();
  }, [user.id]);

  const create = async () => {
    setBusy("create");
    setError(null);
    try {
      const { document } = await api.createDoc();
      navigate(`/doc/${document.id}`);
    } catch (e: any) {
      setError(e.message);
      setBusy(null);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError(`"${file.name}" is larger than 2 MB.`);
      return;
    }
    setBusy("import");
    setError(null);
    try {
      const { document } = await api.importFile(file);
      navigate(`/doc/${document.id}`);
    } catch (e: any) {
      setError(e.message);
      setBusy(null);
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const remove = async (doc: DocSummary) => {
    if (!confirm(`Delete "${doc.title}"? People it's shared with will lose access too.`)) return;
    try {
      await api.deleteDoc(doc.id);
      load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <main className="home">
      <section className="actions">
        <button className="btn primary" onClick={create} disabled={!!busy}>
          {busy === "create" ? "Creating…" : "+ New document"}
        </button>
        <button className="btn" onClick={() => fileInput.current?.click()} disabled={!!busy}>
          {busy === "import" ? "Importing…" : "Import file"}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={UPLOAD_ACCEPT}
          hidden
          onChange={(e) => onFile(e.target.files?.[0])}
          data-testid="import-input"
        />
        <span className="muted small">{UPLOAD_HINT}</span>
      </section>

      {error && <p className="error" role="alert">{error}</p>}

      {!docs ? (
        !error && <p className="muted">Loading documents…</p>
      ) : (
        <>
          <DocSection
            title="My documents"
            empty="You haven't created any documents yet. Start one or import a file."
            docs={docs.owned}
            onDelete={remove}
          />
          <DocSection
            title="Shared with me"
            empty="Nothing has been shared with you yet."
            docs={docs.shared}
          />
        </>
      )}
    </main>
  );
}

function DocSection(props: { title: string; empty: string; docs: DocSummary[]; onDelete?: (d: DocSummary) => void }) {
  return (
    <section className="doc-section">
      <h2>
        {props.title} <span className="count">{props.docs.length}</span>
      </h2>
      {props.docs.length === 0 ? (
        <p className="muted empty">{props.empty}</p>
      ) : (
        <ul className="doc-list">
          {props.docs.map((d) => (
            <li key={d.id}>
              <a className="doc-row" href={`#/doc/${d.id}`}>
                <span className="doc-icon" aria-hidden>▤</span>
                <span className="doc-title">{d.title}</span>
                <span className="doc-meta">
                  {d.role === "owner" ? (
                    d.shareCount ? <span className="badge shared">Shared with {d.shareCount}</span> : <span className="badge">Private</span>
                  ) : (
                    <>
                      <span className="muted small">Owner: {d.owner.name}</span>
                      <span className={`badge ${d.role}`}>{d.role === "editor" ? "Can edit" : "View only"}</span>
                    </>
                  )}
                  <span className="muted small">Edited {timeAgo(d.updatedAt)}</span>
                </span>
              </a>
              {props.onDelete && (
                <button className="icon-btn danger" title="Delete document" aria-label={`Delete ${d.title}`} onClick={() => props.onDelete!(d)}>
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
