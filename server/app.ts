import express, { type Request } from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DocumentRow, Role, Sql, UserRow } from "./db.ts";
import { SESSION_COOKIE, currentUser, loadUser, requireUser, sign } from "./auth.ts";
import { HttpError, errorHandler } from "./errors.ts";
import { sanitizeDocHtml } from "./sanitize.ts";
import { MAX_UPLOAD_BYTES, SUPPORTED_EXTENSIONS, importFile } from "./importers.ts";

export interface AppOptions {
  sql: Sql;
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

// ---- SQL ----------------------------------------------------------------------

const SQL = {
  userByEmail: "SELECT id, email, name FROM users WHERE email = ?",
  userById: "SELECT id, email, name FROM users WHERE id = ?",
  allUsers: "SELECT id, email, name FROM users ORDER BY name",
  docById: "SELECT * FROM documents WHERE id = ?",
  shareRole: "SELECT role FROM document_shares WHERE document_id = ? AND user_id = ?",
  ownedDocs: `SELECT d.id, d.title, d.updated_at, u.name AS owner_name, u.email AS owner_email,
                     (SELECT COUNT(*) FROM document_shares s WHERE s.document_id = d.id) AS share_count
                FROM documents d JOIN users u ON u.id = d.owner_id
               WHERE d.owner_id = ? ORDER BY d.updated_at DESC`,
  sharedDocs: `SELECT d.id, d.title, d.updated_at, s.role, u.name AS owner_name, u.email AS owner_email
                 FROM document_shares s
                 JOIN documents d ON d.id = s.document_id
                 JOIN users u ON u.id = d.owner_id
                WHERE s.user_id = ? ORDER BY d.updated_at DESC`,
  insertDoc: `INSERT INTO documents (id, owner_id, title, content_html, version, created_at, updated_at)
              VALUES (?, ?, ?, ?, 1, ?, ?)`,
  // Optimistic concurrency: only applies if nobody saved since baseVersion.
  updateDoc: `UPDATE documents SET title = ?, content_html = ?, version = version + 1, updated_at = ?
               WHERE id = ? AND version = ?`,
  deleteDoc: "DELETE FROM documents WHERE id = ?",
  deleteDocShares: "DELETE FROM document_shares WHERE document_id = ?",
  sharesForDoc: `SELECT s.user_id, s.role, u.name, u.email FROM document_shares s JOIN users u ON u.id = s.user_id
                  WHERE s.document_id = ? ORDER BY u.name`,
  upsertShare: `INSERT INTO document_shares (document_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
                ON CONFLICT(document_id, user_id) DO UPDATE SET role = excluded.role`,
  deleteShare: "DELETE FROM document_shares WHERE document_id = ? AND user_id = ?",
};

const now = () => new Date().toISOString();
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

export function createApp({ sql, sessionSecret }: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
  // Hosts like Render and Vercel terminate TLS at a proxy; trust it so req.secure is accurate.
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use(loadUser(sql, sessionSecret));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  /**
   * Loads a document and the caller's role on it. A document the caller cannot
   * see is reported as 404, not 403, so ids don't reveal which documents exist.
   */
  async function loadDocFor(req: Request, minRole: Role = "viewer") {
    const user = currentUser(req);
    const doc = await sql.get<DocumentRow>(SQL.docById, [String(req.params.id)]);
    if (!doc) throw new HttpError(404, "not_found", "Document not found.");

    let role: Role | null = null;
    if (doc.owner_id === user.id) role = "owner";
    else role = (await sql.get<{ role: Role }>(SQL.shareRole, [doc.id, user.id]))?.role ?? null;
    if (!role) throw new HttpError(404, "not_found", "Document not found.");

    if (RANK[role] < RANK[minRole]) {
      const msg = minRole === "owner" ? "Only the owner can do that." : "You have view-only access to this document.";
      throw new HttpError(403, "forbidden", msg);
    }
    return { doc, role, user };
  }

  async function serializeDoc(doc: DocumentRow, role: Role) {
    const owner = (await sql.get<UserRow>(SQL.userById, [doc.owner_id]))!;
    const shares =
      role === "owner"
        ? (await sql.all<{ user_id: string; role: string; name: string; email: string }>(SQL.sharesForDoc, [doc.id])).map((s) => ({
            userId: s.user_id,
            name: s.name,
            email: s.email,
            role: s.role,
          }))
        : undefined;
    return {
      id: doc.id,
      title: doc.title,
      contentHtml: doc.content_html,
      version: doc.version,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      owner,
      role,
      shares,
    };
  }

  async function reload(id: string) {
    return (await sql.get<DocumentRow>(SQL.docById, [id]))!;
  }

  async function createDocument(ownerId: string, docTitle: string, html: string) {
    const id = randomUUID();
    const ts = now();
    await sql.run(SQL.insertDoc, [id, ownerId, docTitle, sanitizeDocHtml(html), ts, ts]);
    return reload(id);
  }

  // ---- auth ----------------------------------------------------------------

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/users", async (_req, res) => {
    // Public on purpose: the sign-in screen lists the demo accounts.
    res.json({ users: await sql.all<UserRow>(SQL.allUsers) });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { email } = loginBody.parse(req.body);
    const user = await sql.get<UserRow>(SQL.userByEmail, [email]);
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

  app.get("/api/documents", requireUser, async (req, res) => {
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
    const [owned, shared] = await Promise.all([sql.all<Row>(SQL.ownedDocs, [user.id]), sql.all<Row>(SQL.sharedDocs, [user.id])]);
    res.json({
      owned: owned.map((r) => toSummary(r, "owner")),
      shared: shared.map((r) => toSummary(r, r.role!)),
    });
  });

  app.post("/api/documents", requireUser, async (req, res) => {
    const user = currentUser(req);
    const body = createBody.parse(req.body ?? {});
    const doc = await createDocument(user.id, body.title ?? "Untitled document", body.contentHtml ?? "");
    res.status(201).json({ document: await serializeDoc(doc, "owner") });
  });

  app.post("/api/documents/import", requireUser, upload.single("file"), async (req, res) => {
    const user = currentUser(req);
    if (!req.file) throw new HttpError(400, "missing_file", "Choose a file to upload.");
    const imported = await importFile(req.file.originalname, req.file.buffer);
    const doc = await createDocument(user.id, imported.title, imported.contentHtml);
    res.status(201).json({ document: await serializeDoc(doc, "owner") });
  });

  app.get("/api/documents/:id", requireUser, async (req, res) => {
    const { doc, role } = await loadDocFor(req);
    res.json({ document: await serializeDoc(doc, role) });
  });

  app.patch("/api/documents/:id", requireUser, async (req, res) => {
    const { doc, role } = await loadDocFor(req, "editor");
    const body = updateBody.parse(req.body);
    const nextTitle = body.title ?? doc.title;
    const nextHtml = body.contentHtml !== undefined ? sanitizeDocHtml(body.contentHtml) : doc.content_html;

    const result = await sql.run(SQL.updateDoc, [nextTitle, nextHtml, now(), doc.id, body.baseVersion]);
    if (result.changes === 0) {
      throw new HttpError(409, "version_conflict", "This document was changed by someone else since you opened it.", {
        document: await serializeDoc(await reload(doc.id), role),
      });
    }
    res.json({ document: await serializeDoc(await reload(doc.id), role) });
  });

  app.delete("/api/documents/:id", requireUser, async (req, res) => {
    const { doc } = await loadDocFor(req, "owner");
    // Explicit rather than relying on ON DELETE CASCADE, which needs a per-connection PRAGMA.
    await sql.batch([
      { sql: SQL.deleteDocShares, args: [doc.id] },
      { sql: SQL.deleteDoc, args: [doc.id] },
    ]);
    res.status(204).end();
  });

  // ---- sharing ---------------------------------------------------------------

  app.post("/api/documents/:id/shares", requireUser, async (req, res) => {
    const { doc, user } = await loadDocFor(req, "owner");
    const body = shareBody.parse(req.body);
    const target = await sql.get<UserRow>(SQL.userByEmail, [body.email]);
    if (!target) throw new HttpError(404, "unknown_user", `No user with email ${body.email}.`);
    if (target.id === user.id) throw new HttpError(400, "cannot_share_with_self", "You already own this document.");
    await sql.run(SQL.upsertShare, [doc.id, target.id, body.role, now()]);
    res.status(201).json({ document: await serializeDoc(doc, "owner") });
  });

  app.patch("/api/documents/:id/shares/:userId", requireUser, async (req, res) => {
    const { doc } = await loadDocFor(req, "owner");
    const { role } = shareUpdateBody.parse(req.body);
    const userId = String(req.params.userId);
    if (!(await sql.get(SQL.shareRole, [doc.id, userId]))) throw new HttpError(404, "not_found", "That person doesn't have access.");
    await sql.run(SQL.upsertShare, [doc.id, userId, role, now()]);
    res.json({ document: await serializeDoc(doc, "owner") });
  });

  app.delete("/api/documents/:id/shares/:userId", requireUser, async (req, res) => {
    const { doc } = await loadDocFor(req, "owner");
    await sql.run(SQL.deleteShare, [doc.id, String(req.params.userId)]);
    res.json({ document: await serializeDoc(doc, "owner") });
  });

  app.get("/api/meta", (_req, res) => {
    res.json({ upload: { extensions: SUPPORTED_EXTENSIONS, maxBytes: MAX_UPLOAD_BYTES } });
  });

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "not_found", "No such API route.")));
  app.use(errorHandler);
  return app;
}
