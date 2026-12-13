# Architecture note

## Shape

One TypeScript codebase, one deployable service.

```
Vercel:   Browser ──▶ CDN (static React app)
                 └──▶ /api/* ──▶ one serverless function (bundled Express) ──▶ Turso (hosted SQLite, over HTTP)

Local / Docker:  Browser ──▶ one Node server (Express API + built client) ──▶ SQLite file (node:sqlite)
```

- **Frontend:** React 19 + Vite. The editor is TipTap (ProseMirror), which provides a correct editing model, keyboard shortcuts, undo history and list behaviour. Routing is a few lines of hash routing, so deep links work on any host without server rewrites.
- **Backend:** Express 5 with zod validation and one JSON error shape. Routes live in `createApp(db)`, so tests run the real app against an in-memory database.
- **Storage:** SQLite everywhere, behind a four-method async interface (`all/get/run/batch`) with two drivers. Locally and in Docker it's Node's built-in `node:sqlite` (a file, no account, no native build). On Vercel, whose functions have no persistent disk, it's Turso via `@libsql/client/web` (plain `fetch`, no native code). Same schema, same SQL. The test suite runs against both drivers. There are three tables: `users`, `documents` (with a `version` counter) and `document_shares (document_id, user_id, role)`.
- **Vercel packaging:** `scripts/build-vercel.mjs` writes Vercel's Build Output API directly. The client goes to the CDN, and the API is bundled with esbuild into one self-contained function, so there's no guessing how the platform compiles TypeScript. The function's routing rewrite is normalised in `server/vercel.ts`, and the DB connection and migrations run once per warm instance.

## What I prioritized, and why

1. **A coherent editing loop first.** Create → type → autosave → reload → it's all still there. This is the core of the product, so it got the most care: debounced autosave with a visible status, flushing on navigation, a warning on tab close, `Ctrl+S`, and retry on network errors.
2. **Sharing with real enforcement, not just UI.** Every document route resolves the caller's role (owner / editor / viewer) on the server. Documents you can't see return **404, not 403**, so IDs don't reveal what exists. Only owners can share, change roles, revoke or delete. The UI mirrors the same rules: read-only editor and no toolbar for viewers, and a Share button only for owners.
3. **Not losing people's work.** A "collaborative" editor with last-write-wins would silently drop edits. Saves carry `baseVersion`, and the `UPDATE … WHERE version = ?` is atomic. A stale save gets a 409 with the current document, and the user chooses to load theirs or keep their own. Open documents also poll every 10 s and pick up others' changes while you aren't mid-edit.
4. **Safe stored content.** Documents are stored as HTML because it's the editor's native format and maps directly to imports. Because HTML is a script vector, *every* write path (editor saves and all three importers) goes through one server-side allowlist (`sanitize.ts`) of exactly the tags the editor supports. Tests cover this.
5. **An import feature people would actually use.** Turning `.txt` / `.md` / `.docx` into a new editable document, with headings, emphasis, underline and lists preserved, covers real "I have notes in a file" cases. Limits (types, 2 MB) are shown in the UI next to the button, enforced on the server, and also checked client-side for fast feedback.

## Deliberate trade-offs

| Decision | Why | Cost / what changes at scale |
| --- | --- | --- |
| Mocked auth (pick a seeded user; HMAC-signed HttpOnly cookie) | Reviewers can test multi-user sharing in seconds. The cookie can't be forged from the browser. | No passwords or sign-up. Real auth (OAuth/SSO) would replace only `/login`, because everything downstream uses `req.user`. |
| Optimistic locking + polling instead of real-time co-editing | Real-time editing (CRDT via Yjs + WebSockets) is a project of its own. Conflict detection delivers the important guarantee, no silent data loss, in a fraction of the scope. | Two editors can't type in the same doc simultaneously without a conflict prompt. Next step: Yjs + `y-prosemirror` over WebSockets, persisting snapshots. |
| HTML storage | Native to the editor and importers, human-readable, easy to export later. | Needs sanitization, which is done. Diffing and comments would be easier on ProseMirror JSON. |
| SQLite (local) / Turso (Vercel) | No setup for reviewers running locally. Serverless-safe storage on Vercel without changing the SQL. Transactional, relational sharing model. | Turso adds a network hop per query (fine at this scale). The schema also ports directly to Postgres. |
| Same origin for API and client | One URL, no CORS, cookies just work. | None at this scale. |
| Import creates a new document (not "insert into current doc") | Clearest mental model and simplest error handling. | Inserting into an existing draft is a small addition: same converter, `insertContent` on the client. |

## Not built (on purpose, for the timebox)

Real-time cursors and presence, comments, version history and restore, link sharing and public access, folders and search, export to `.docx`/PDF, images in documents, rate limiting, and a CSRF token. Cookies are `SameSite=Lax`, and all mutating routes take JSON or multipart, which limits CSRF exposure for this scope.

## What I'd do next

1. Real-time co-editing with Yjs (keeps the existing role checks on the socket handshake).
2. Version history, which the `version` column already makes possible: store snapshots per save and add restore.
3. Commit the Playwright end-to-end script I used for manual verification and run it in CI next to the API tests.
4. Real auth and invitations for emails that don't have an account yet.
