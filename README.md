# Ajaia Docs

A lightweight collaborative document editor: create and format documents in the browser, import files, and share them with teammates as editors or viewers.

**Live demo:** _add your deployment URL here_

![Editor](docs/editor.png)

## What you can do

| Area | What's there |
| --- | --- |
| Documents | Create, rename (click the title), edit, delete. Autosaves about a second after you stop typing, shows save status, and warns before leaving with unsaved changes. `Ctrl/Cmd+S` saves immediately. |
| Formatting | Normal text and Heading 1–3, bold, italic, underline, strikethrough, bulleted and numbered lists, quotes, undo/redo, clear formatting. Standard keyboard shortcuts work. |
| File import | **Import file** turns a `.txt`, `.md` or `.docx` file (max 2 MB) into a new editable document. Headings, bold/italic/underline and lists carry over. Other file types are rejected with a clear message. Sample files are in [`samples/`](samples). |
| Sharing | The owner shares by email as **Can edit** or **Can view**, can change roles, and can revoke access. The home page splits **My documents** from **Shared with me**, with owner and access badges. Viewers get a read-only editor. |
| Concurrent edits | If two people save the same document at the same time, the second save gets a conflict banner instead of silently overwriting. They can **Load their version** or **Keep mine**. Open documents also pick up other people's saves while you aren't typing. |
| Persistence | SQLite. Documents (as sanitized HTML), sharing and versions survive refreshes and restarts. |

## Demo accounts

Sign-in is mocked: pick one of three seeded accounts. There are no passwords.

| Name | Email |
| --- | --- |
| Alice Chen | alice@ajaia.dev |
| Bob Okafor | bob@ajaia.dev |
| Carol Singh | carol@ajaia.dev |

**To try sharing:** sign in as Alice in one browser, create a document, then click **Share** and add `bob@ajaia.dev`. Open a private window, sign in as Bob, and the document appears under **Shared with me**. Use **Switch user** to change accounts in the same window.

## Run it locally

Requires **Node.js 22.13 or newer**. The app uses Node's built-in SQLite module, so there's no native database driver to compile.

```bash
npm install
npm run dev        # API on :3001 + Vite dev server on http://localhost:5173
```

Other scripts:

```bash
npm test           # API test suite (Vitest + Supertest, in-memory DB)
npm run typecheck  # TypeScript, client and server
npm run build      # typecheck + production build of the client into dist/client
npm start          # production mode: one server on http://localhost:3001 serving API + app
```

The database file is created at `data/ajaia-docs.db`. Delete it to start fresh; the demo users are re-seeded on boot.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | HTTP port |
| `DB_PATH` | `data/ajaia-docs.db` | SQLite file location. Point it at a persistent disk in production. |
| `SESSION_SECRET` | dev-only value | Signs the session cookie. **Set this in production.** |

## Deploy

The app is a single Node service: the API also serves the built frontend. Two ready-made paths:

**Render (recommended).** Push this repo to GitHub, then in Render choose **New → Blueprint** and select the repo. [`render.yaml`](render.yaml) builds the Dockerfile, generates `SESSION_SECRET`, and mounts a 1 GB disk at `/data` for the database. Persistent disks need a paid instance (Starter). On the free plan, remove the `disk` block: the app still works, but documents reset whenever the service restarts or redeploys.

**Any Docker host** (Railway, Fly.io, a VM):

```bash
docker build -t ajaia-docs .
docker run -p 3001:3001 -e SESSION_SECRET=change-me -v ajaia-data:/data ajaia-docs
```

Health check: `GET /api/health`.

## API

All responses are JSON. Errors look like `{ "error": { "code", "message" } }`.

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/users` | anyone | Demo accounts, for the sign-in screen |
| `POST` | `/api/auth/login` · `/logout` | anyone | `{ email }` sets a signed HttpOnly cookie |
| `GET` | `/api/auth/me` | signed in | Current user |
| `GET` | `/api/documents` | signed in | `{ owned, shared }` |
| `POST` | `/api/documents` | signed in | Create (`title?`, `contentHtml?`) |
| `POST` | `/api/documents/import` | signed in | Multipart `file`: `.txt`, `.md`, `.docx`, ≤ 2 MB |
| `GET` | `/api/documents/:id` | owner, editor, viewer | Others get 404 |
| `PATCH` | `/api/documents/:id` | owner, editor | `{ title?, contentHtml?, baseVersion }`. 409 if `baseVersion` is stale. |
| `DELETE` | `/api/documents/:id` | owner | |
| `POST` | `/api/documents/:id/shares` | owner | `{ email, role: "viewer" \| "editor" }` |
| `PATCH` · `DELETE` | `/api/documents/:id/shares/:userId` | owner | Change role / revoke |

## Project layout

```
server/
  index.ts        boot: env, database, serve built client
  app.ts          routes, validation (zod), access control
  db.ts           schema, migrations, seed users
  auth.ts         mocked sign-in, signed session cookie
  importers.ts    .txt / .md / .docx → HTML
  sanitize.ts     HTML allowlist applied to everything stored
  errors.ts       consistent JSON errors
  app.test.ts     API tests
client/src/
  App.tsx         routing + top bar
  Login.tsx       demo account picker
  DocList.tsx     owned vs shared lists, create, import
  EditorPage.tsx  TipTap editor, autosave, conflicts, polling
  Toolbar.tsx     formatting controls
  ShareDialog.tsx sharing UI
samples/          files to try the importer with
```

## Tests

`npm test` runs 13 API tests against an in-memory database. They cover:

- Create, rename, edit and reopen a document with every formatting type intact
- XSS: scripts, event handlers and images stripped from saved HTML
- Validation (empty title) and optimistic-locking conflicts (409 returns the current version)
- The sharing matrix: a non-shared user gets 404; viewers can read but not write or reshare; editors can write but not delete or manage sharing; revoking access works; owned and shared lists are separate
- Share validation: unknown user, sharing with yourself, invalid role
- Import of `.md` and `.docx` with formatting preserved, unsupported types (415), oversized files (413), and corrupt `.docx` files (422)
- Auth: no session, forged cookie, unknown account

The UI flows were also checked end to end in a real browser (Playwright): create and format, reload, share, viewer read-only mode, upgrade to editor, two-user conflict, denied access, and imports. That script isn't part of the repo; see the architecture note for what I'd add next.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design decisions and trade-offs.
