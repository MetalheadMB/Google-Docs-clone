import express, { type Request } from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { type Db, type DocumentRow, type Role, type UserRow, tx } from "./db.ts";
import { SESSION_COOKIE, currentUser, loadUser, requireUser, sign } from "./auth.ts";
import { HttpError, errorHandler } from "./errors.ts";
import { sanitizeDocHtml } from "./sanitize.ts";
import { MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS, importFile } from "./importers.ts";

export interface AppOptions {
  db: Db;
  sessionSecret: string;
}

// ---- validation schemas ---------------------------------------------------

const title = z.string().trim().min(1, "Title cannot be empty").max(200, "Title is too long (max 200 characters)");
const contentHtml = z.string().max(1_000_000, "Document is too large (max ~1 MB)");

const loginBody = z.object({ email: z.string().trim().toLowerCase().email() });
const createBody = z.object({ title: title.optional(), contentHtml: contentHtml.optional() });
const updateBody = z
  .object({ title: title.optional(), contentHtml: contentHtml.optional(), baseVersion: z.number().int().positive() })
  .refine((b) => b.title !== undefined || b.contentHtml !== undefined, "Nothing to update");
const shareBody = z.object({ email: z.string().trim().toLowerCase().email(), role: z.enum(["viewer", "editor"]) });
const shareUpdateBody = z.object({ role: z.enum(["viewer", "editor"]) });

// ---- helpers ---------------------------------------------------------------

const now = () => new Date().toISOString();

export function createApp({ db, sessionSecret }: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  // Hosts like Render terminate TLS at a proxy; trust it so req.secure is accurate.
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use(loadUser(db, sessionSecret));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  const q = {
    userByEmail: db.prepare("SELECT id, email, name FROM users WHERE email = ?"),
    allUsers: db.prepare("SELECT id, email, name FROM users ORDER BY name"),
    docById: db.prepare("SELECT * FROM documents WHERE id = ?"),
    shareRole: db.prepare("SELECT role FROM document_shares WHERE document_id = ? AND user_id = ?"),
    ownedDocs: db.prepare(
      `SELECT d.id, d.title, d.updated_at, d.version, u.name AS owner_name, u.email AS owner_email,
              (SELECT COUNT(*) FROM document_shares s WHERE s.document_id = d.id) AS share_count
         FROM documents d JOIN users u ON u.id = d.owner_id
        WHERE d.owner_id = ? ORDER BY d.updated_at DESC`,
    ),
    sharedDocs: db.prepare(
      `SELECT d.id, d.title, d.updated_at, d.version, s.role, u.name AS owner_name, u.email AS owner_email
         FROM document_shares s
         JOIN documents d ON d.id = s.document_id
         JOIN users u ON u.id = d.owner_id
        WHERE s.user_id = ? ORDER BY d.updated_at DESC`,
    ),
    insertDoc: db.prepare(
      `INSERT INTO documents (id, owner_id, title, content_html, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    ),
    // Optimistic concurrency: only applies if nobody saved since baseVersion.
    updateDoc: db.prepare(
      `UPDATE documents SET title = ?, content_html = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?`,
    ),
    deleteDoc: db.prepare("DELETE FROM documents WHERE id = ?"),
    sharesForDoc: db.prepare(
      `SELECT s.user_id, s.role, u.name, u.email FROM document_shares s JOIN users u ON u.id = s.user_id
        WHERE s.document_id = ? ORDER BY u.name`,
    ),
    upsertShare: db.prepare(
      `INSERT INTO document_shares (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(document_id, user_id) DO UPDATE SET role = excluded.role`,
    ),
    deleteShare: db.prepare("DELETE FROM document_shares WHERE document_id = ? AND user_id = ?"),
    ownerOf: db.prepare("SELECT id, email, name FROM users WHERE id = ?"),
  };

  /**
   * Loads a document and the caller's role on it. A document the caller cannot
   * see is reported as 404, not 403, so ids don't reveal which documents exist.
   */
  function loadDocFor(req: Request, minRole: Role = "viewer"): { doc: DocumentRow; role: Role; user: UserRow } {
    const user = currentUser(req);
    const doc = q.docById.get(String(req.params.id)) as unknown as DocumentRow | undefined;
    if (!doc) throw new HttpError(404, "not_found", "Document not found.");

    let role: Role | null = null;
    if (doc.owner_id === user.id) role = "owner";
    else role = ((q.shareRole.get(doc.id, user.id) as unknown as { role: Role } | undefined)?.role) ?? null;
    if (!role) throw new HttpError(404, "not_found", "Document not found.");

    const rank: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
    if (rank[role] < rank[minRole]) {
      const msg = minRole === "owner" ? "Only the owner can do that." : "You have view-only access to this document.";
      throw new HttpError(403, "forbidden", msg);
    }
    return { doc, role, user };
  }

  function serializeDoc(doc: DocumentRow, role: Role) {
    const owner = q.ownerOf.get(doc.owner_id) as unknown as UserRow;
    return {
      id: doc.id,
      title: doc.title,
      contentHtml: doc.content_html,
      version: doc.version,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      owner,
      role,
      shares:
        role === "owner"
          ? (q.sharesForDoc.all(doc.id) as unknown as Array<{ user_id: string; role: string; name: string; email: string }>).map((s) => ({
              userId: s.user_id,
              name: s.name,
              email: s.email,
              role: s.role,
            }))
          : undefined,
    };
  }

  function createDocument(ownerId: string, docTitle: string, html: string) {
    const id = randomUUID();
    const ts = now();
    q.insertDoc.run(id, ownerId, docTitle, sanitizeDocHtml(html), ts, ts);
    return q.docById.get(id) as unknown as DocumentRow;
  }

  // ---- auth ----------------------------------------------------------------

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/users", (_req, res) => {
    // Public on purpose: the sign-in screen lists the demo accounts.
    res.json({ users: q.allUsers.all() });
  });

  app.post("/api/auth/login", (req, res) => {
    const { email } = loginBody.parse(req.body);
    const user = q.userByEmail.get(email) as unknown as UserRow | undefined;
    if (!user) throw new HttpError(401, "unknown_user", "No demo account with that email.");
    res.cookie(SESSION_COOKIE, sign(user.id, sessionSecret), {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure, // Secure flag whenever served over HTTPS
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
    res.json({ user });
  });

  app.post("/api/auth/logout", (_req, res) => {
    res.clearCookie(SESSION_COOKIE);
    res.status(204).end();
  });

  app.get("/api/auth/me", requireUser, (req, res) => {
    res.json({ user: currentUser(req) });
  });

  // ---- documents -----------------------------------------------------------

  app.get("/api/documents", requireUser, (req, res) => {
    const user = currentUser(req);
    type Row = { id: string; title: string; updated_at: string; owner_name: string; owner_email: string; role?: Role; share_count?: number };
    const toSummary = (r: Row, role: Role) => ({
      id: r.id,
      title: r.title,
      updatedAt: r.updated_at,
      owner: { name: r.owner_name, email: r.owner_email },
      role,
      shareCount: r.share_count,
    });
    res.json({
      owned: (q.ownedDocs.all(user.id) as unknown as Row[]).map((r) => toSummary(r, "owner")),
      shared: (q.sharedDocs.all(user.id) as unknown as Row[]).map((r) => toSummary(r, r.role!)),
    });
  });

  app.post("/api/documents", requireUser, (req, res) => {
    const user = currentUser(req);
    const body = createBody.parse(req.body ?? {});
    const doc = createDocument(user.id, body.title ?? "Untitled document", body.contentHtml ?? "");
    res.status(201).json({ document: serializeDoc(doc, "owner") });
  });

  app.post("/api/documents/import", requireUser, upload.single("file"), async (req, res) => {
    const user = currentUser(req);
    if (!req.file) throw new HttpError(400, "missing_file", "Choose a file to upload.");
    const imported = await importFile(req.file.originalname, req.file.buffer);
    const doc = createDocument(user.id, imported.title, imported.contentHtml);
    res.status(201).json({ document: serializeDoc(doc, "owner") });
  });

  app.get("/api/documents/:id", requireUser, (req, res) => {
    const { doc, role } = loadDocFor(req);
    res.json({ document: serializeDoc(doc, role) });
  });

  app.patch("/api/documents/:id", requireUser, (req, res) => {
    const { doc, role } = loadDocFor(req, "editor");
    const body = updateBody.parse(req.body);
    const nextTitle = body.title ?? doc.title;
    const nextHtml = body.contentHtml !== undefined ? sanitizeDocHtml(body.contentHtml) : doc.content_html;

    const result = q.updateDoc.run(nextTitle, nextHtml, now(), doc.id, body.baseVersion);
    if (result.changes === 0) {
      const current = q.docById.get(doc.id) as unknown as DocumentRow;
      throw new HttpError(409, "version_conflict", "This document was changed by someone else since you opened it.", {
        document: serializeDoc(current, role),
      });
    }
    res.json({ document: serializeDoc(q.docById.get(doc.id) as unknown as DocumentRow, role) });
  });

  app.delete("/api/documents/:id", requireUser, (req, res) => {
    const { doc } = loadDocFor(req, "owner");
    q.deleteDoc.run(doc.id);
    res.status(204).end();
  });

  // ---- sharing ---------------------------------------------------------------

  app.post("/api/documents/:id/shares", requireUser, (req, res) => {
    const { doc, user } = loadDocFor(req, "owner");
    const body = shareBody.parse(req.body);
    const target = q.userByEmail.get(body.email) as unknown as UserRow | undefined;
    if (!target) throw new HttpError(404, "unknown_user", `No user with email ${body.email}.`);
    if (target.id === user.id) throw new HttpError(400, "cannot_share_with_self", "You already own this document.");
    tx(db, () => q.upsertShare.run(doc.id, target.id, body.role, now()));
    res.status(201).json({ document: serializeDoc(q.docById.get(doc.id) as unknown as DocumentRow, "owner") });
  });

  app.patch("/api/documents/:id/shares/:userId", requireUser, (req, res) => {
    const { doc } = loadDocFor(req, "owner");
    const { role } = shareUpdateBody.parse(req.body);
    if (!q.shareRole.get(doc.id, String(req.params.userId))) throw new HttpError(404, "not_found", "That person doesn't have access.");
    q.upsertShare.run(doc.id, String(req.params.userId), role, now());
    res.json({ document: serializeDoc(doc, "owner") });
  });

  app.delete("/api/documents/:id/shares/:userId", requireUser, (req, res) => {
    const { doc } = loadDocFor(req, "owner");
    q.deleteShare.run(doc.id, String(req.params.userId));
    res.json({ document: serializeDoc(doc, "owner") });
  });

  app.get("/api/meta", (_req, res) => {
    res.json({ upload: { extensions: SUPPORTED_EXTENSIONS, maxBytes: MAX_UPLOAD_BYTES } });
  });

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "not_found", "No such API route.")));
  app.use(errorHandler);
  return app;
}
