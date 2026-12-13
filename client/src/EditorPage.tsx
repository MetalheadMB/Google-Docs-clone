import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { api, ApiError, timeAgo, type Doc, type User } from "./api.ts";
import { Toolbar } from "./Toolbar.tsx";
import { ShareDialog } from "./ShareDialog.tsx";

type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";

const AUTOSAVE_DELAY_MS = 800;
const POLL_MS = 10_000;

export function EditorPage({ id, user }: { id: string; user: User }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [title, setTitle] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictDoc, setConflictDoc] = useState<Doc | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);

  // Save bookkeeping lives in refs so the debounced callbacks always see the latest values.
  const version = useRef(0);
  const pending = useRef<{ title?: string; contentHtml?: string }>({});
  const inFlight = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const lastSavedHtml = useRef<string | null>(null); // to ignore no-op updates
  const editableRef = useRef(false);

  const canEdit = doc?.role === "owner" || doc?.role === "editor";

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true } }),
      Placeholder.configure({ placeholder: "Start writing…" }),
    ],
    editable: false,
    content: "",
    onUpdate: ({ editor }) => {
      if (!editableRef.current) return;
      const html = editor.getHTML();
      if (html === lastSavedHtml.current && pending.current.contentHtml === undefined) return;
      pending.current.contentHtml = html;
      markDirty();
    },
  });

  const save = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (inFlight.current) return; // the in-flight save re-checks pending when it finishes
    const patch = pending.current;
    if (patch.title === undefined && patch.contentHtml === undefined) return;

    pending.current = {};
    inFlight.current = true;
    setSaveState("saving");
    try {
      const { document } = await api.updateDoc(id, { ...patch, baseVersion: version.current });
      version.current = document.version;
      if (patch.contentHtml !== undefined) lastSavedHtml.current = patch.contentHtml;
      setDoc((d) => (d ? { ...d, title: document.title, version: document.version, updatedAt: document.updatedAt } : document));
      setSaveError(null);
      setSaveState("saved");
    } catch (e) {
      // Put the unsaved changes back (newer edits made during the request win).
      pending.current = { ...patch, ...pending.current };
      if (e instanceof ApiError && e.code === "version_conflict") {
        setConflictDoc(e.details.document as Doc);
        setSaveState("conflict");
      } else {
        setSaveError(e instanceof Error ? e.message : "Save failed");
        setSaveState("error");
      }
    } finally {
      inFlight.current = false;
    }
    if (pending.current.title !== undefined || pending.current.contentHtml !== undefined) {
      if (!conflictRef.current) schedule();
    }
  }, [id]);

  const conflictRef = useRef(false);
  useEffect(() => {
    conflictRef.current = saveState === "conflict";
  }, [saveState]);

  const schedule = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(save, AUTOSAVE_DELAY_MS);
  }, [save]);

  function markDirty() {
    setRemoteNote(null);
    if (conflictRef.current) return; // wait for the user to resolve the conflict
    setSaveState((s) => (s === "saving" ? s : "dirty"));
    schedule();
  }

  // Load the document.
  useEffect(() => {
    let cancelled = false;
    api
      .getDoc(id)
      .then(({ document }) => {
        if (cancelled) return;
        setDoc(document);
        setTitle(document.title);
        version.current = document.version;
        document.title && (window.document.title = `${document.title} · Ajaia Docs`);
      })
      .catch((e) => !cancelled && setLoadError(e));
    return () => {
      cancelled = true;
      window.document.title = "Ajaia Docs";
    };
  }, [id]);

  // Put content into the editor once both exist.
  useEffect(() => {
    if (!editor || !doc || editor.isDestroyed) return;
    if (lastSavedHtml.current === null) {
      editor.commands.setContent(doc.contentHtml, { emitUpdate: false });
      lastSavedHtml.current = editor.getHTML();
    }
    editableRef.current = canEdit;
    editor.setEditable(canEdit, false); // false: don't emit an update (it would trigger a save)
  }, [editor, doc?.id, canEdit]);

  // Light collaboration: pick up other people's saves while you aren't mid-edit.
  useEffect(() => {
    if (!doc) return;
    const t = window.setInterval(async () => {
      if (document.hidden || inFlight.current || saveState !== "saved" || editor?.isFocused) return;
      try {
        const { document: latest } = await api.getDoc(id);
        if (latest.version > version.current && editor && !editor.isDestroyed) {
          version.current = latest.version;
          editor.commands.setContent(latest.contentHtml, { emitUpdate: false });
          lastSavedHtml.current = editor.getHTML();
          setDoc(latest);
          setTitle(latest.title);
          setRemoteNote(`Updated with the latest changes · ${timeAgo(latest.updatedAt)}`);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setLoadError(e); // access revoked or deleted
      }
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [doc?.id, saveState, editor, id]);

  // Warn before leaving with unsaved changes; Ctrl/Cmd+S saves now.
  useEffect(() => {
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (saveState !== "saved") e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canEdit) save();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("keydown", onKey);
    };
  }, [saveState, canEdit, save]);

  // Flush unsaved changes when navigating away inside the app.
  useEffect(() => () => void save(), [save]);

  const commitTitle = () => {
    const next = title.trim();
    if (!doc || !canEdit) return;
    if (!next) {
      setTitle(doc.title);
      return;
    }
    if (next === doc.title) return;
    setTitle(next);
    pending.current.title = next;
    setDoc({ ...doc, title: next });
    window.document.title = `${next} · Ajaia Docs`;
    markDirty();
    save();
  };

  const resolveConflict = (choice: "theirs" | "mine") => {
    if (!conflictDoc || !editor) return;
    version.current = conflictDoc.version;
    setSaveState("saved");
    conflictRef.current = false;
    if (choice === "theirs") {
      pending.current = {};
      editor.commands.setContent(conflictDoc.contentHtml, { emitUpdate: false });
      lastSavedHtml.current = editor.getHTML();
      setDoc(conflictDoc);
      setTitle(conflictDoc.title);
    } else {
      pending.current = { title: title.trim() || conflictDoc.title, contentHtml: editor.getHTML() };
      save();
    }
    setConflictDoc(null);
  };

  if (loadError) {
    return (
      <main className="center">
        <div className="card narrow">
          <h2>{loadError.status === 404 ? "Document not available" : "Couldn't open this document"}</h2>
          <p className="muted">
            {loadError.status === 404
              ? "It may have been deleted, or the owner hasn't shared it with you (or removed your access)."
              : loadError.message}
          </p>
          <a className="btn primary" href="#/">Back to documents</a>
        </div>
      </main>
    );
  }
  if (!doc) return <div className="center muted">Opening document…</div>;

  return (
    <main className="editor-page">
      <div className="doc-header">
        <a href="#/" className="icon-btn" title="All documents" aria-label="Back to all documents">←</a>
        <input
          className="title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setTitle(doc.title);
              (e.target as HTMLInputElement).blur();
            }
          }}
          maxLength={200}
          readOnly={!canEdit}
          aria-label="Document title"
        />
        {canEdit && <SaveIndicator state={saveState} error={saveError} onRetry={save} />}
        <div className="spacer" />
        {doc.role !== "owner" && (
          <span className={`badge ${doc.role}`}>
            {doc.role === "editor" ? "Can edit" : "View only"} · owned by {doc.owner.name}
          </span>
        )}
        {doc.role === "owner" && (
          <button className="btn primary" onClick={() => setShareOpen(true)}>
            Share{doc.shares?.length ? ` · ${doc.shares.length}` : ""}
          </button>
        )}
      </div>

      {saveState === "conflict" && conflictDoc && (
        <div className="banner warn" role="alert">
          Someone else saved this document while you were editing.
          <button className="btn small" onClick={() => resolveConflict("theirs")}>Load their version</button>
          <button className="btn small" onClick={() => resolveConflict("mine")}>Keep mine (overwrite)</button>
        </div>
      )}
      {!canEdit && <div className="banner info">You have view-only access. Ask {doc.owner.name} for edit access.</div>}
      {remoteNote && <div className="banner info subtle">{remoteNote}</div>}

      {canEdit && <Toolbar editor={editor} />}
      <div className="paper" onClick={() => canEdit && editor?.commands.focus()}>
        <EditorContent editor={editor} className="prose" />
      </div>

      {shareOpen && doc.role === "owner" && (
        <ShareDialog doc={doc} currentUser={user} onClose={() => setShareOpen(false)} onChange={(d) => setDoc({ ...doc, shares: d.shares })} />
      )}
    </main>
  );
}

function SaveIndicator({ state, error, onRetry }: { state: SaveState; error: string | null; onRetry: () => void }) {
  const label: Record<SaveState, string> = {
    saved: "All changes saved",
    dirty: "Unsaved changes…",
    saving: "Saving…",
    error: "Couldn't save",
    conflict: "Not saved: conflict",
  };
  return (
    <span className={`save-state ${state}`} aria-live="polite" title={error ?? undefined}>
      {label[state]}
      {state === "error" && (
        <button className="link-btn" onClick={onRetry}>Retry</button>
      )}
    </span>
  );
}
