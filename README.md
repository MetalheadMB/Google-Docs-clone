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
| Persistence | SQLite locally, and Turso (hosted SQLite) on Vercel. Documents (as sanitized HTML), sharing and versions survive refreshes and restarts. |

## Demo accounts

Sign-in is mocked: pick one of three seeded accounts. There are no passwords.

| Name | Email |
| --- | --- |
| Alice Chen | alice@ajaia.dev |
| Bob Okafor | bob@ajaia.dev |
| Carol Singh | carol@ajaia.dev |

**To try sharing:** sign in as Alice in one browser, create a document, then click **Share** and add `bob@ajaia.dev`. Open a private window, sign in as Bob, and the document appears under **Shared with me**. Use **Switch user** to change accounts in the same window.

## Run it locally

Requires **Node.js 22.13 or newer**. Locally the app uses Node's built-in SQLite module: no database account, no native driver to compile.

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
npm run build:vercel  # Vercel build output (.vercel/output): static client + bundled API function
```

The database file is created at `data/ajaia-docs.db`. Delete it to start fresh; the demo users are re-seeded on boot.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3001` | HTTP port |
| `DB_PATH` | `data/ajaia-docs.db` | Local SQLite file location (when Turso isn't configured) |
| `TURSO_DATABASE_URL` | unset | If set, the app uses this Turso/libSQL database instead of a local file, e.g. `libsql://ajaia-docs-yourname.turso.io` |
| `TURSO_AUTH_TOKEN` | unset | Auth token for that database |
| `SESSION_SECRET` | dev-only value | Signs the session cookie. **Set this in production.** |

## Deploy

### Vercel (primary)

Vercel functions have no persistent disk, so on Vercel the app stores data in **[Turso](https://turso.tech)** (hosted SQLite, free tier). The build (`scripts/build-vercel.mjs`) outputs the React app to Vercel's CDN and bundles the whole API into a single serverless function that handles `/api/*`.

1. **Create the database.** Sign up at turso.tech and create a database. Copy its URL (`libsql://….turso.io`) and create an auth token for it. Alternatively, add Turso from Vercel's Marketplace (Storage tab) and connect it to the project; check that the two variables below exist under the names shown, and rename them if they don't.
2. **Import the repo in Vercel:** Add New → Project → select the GitHub repo. `vercel.json` already sets the build command, so leave the framework preset as **Other** and don't change the build settings.
3. **Add environment variables** (Settings → Environment Variables):
   - `TURSO_DATABASE_URL`: the database URL
   - `TURSO_AUTH_TOKEN`: the token
   - `SESSION_SECRET`: any long random string (e.g. the output of `openssl rand -hex 32`)
4. **Deploy.** Tables and the demo users are created automatically on the first request. Check `https://<your-app>.vercel.app/api/health`, then sign in.

If you skip the Turso variables, the API answers 503 ("The database is unavailable") instead of silently losing data.

### Docker / Render (alternative)

The same code also runs as a single long-lived server with a local SQLite file. That needs a persistent disk.

**Render:** New → Blueprint → select the repo. [`render.yaml`](render.yaml) builds the Dockerfile, generates `SESSION_SECRET`, and mounts a 1 GB disk at `/data` (paid Starter plan). Alternatively, set the two Turso variables and drop the disk.

**Any Docker host:**

```bash
docker build -t ajaia-docs .
docker run -p 3001:3001 -e SESSION_SECRET=change-me -v ajaia-data:/data ajaia-docs
```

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
  index.ts        long-running server (local, Docker): serves API + built client
  vercel.ts       Vercel function entry point
  app.ts          routes, validation (zod), access control
  db.ts           schema, migrations, seed users; node:sqlite and Turso drivers
  config.ts       session secret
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
scripts/build-vercel.mjs  Vercel Build Output (static client + bundled function)
samples/          files to try the importer with
```

## Tests

`npm test` runs 29 tests. The API suite runs twice, once on Node's built-in SQLite and once on the libSQL client used with Turso, each against a fresh in-memory database. They cover:

- Create, rename, edit and reopen a document with every formatting type intact
- XSS: scripts, event handlers and images stripped from saved HTML
- Validation (empty title) and optimistic-locking conflicts (409 returns the current version)
- The sharing matrix: a non-shared user gets 404; viewers can read but not write or reshare; editors can write but not delete or manage sharing; revoking access works; owned and shared lists are separate
- Share validation: unknown user, sharing with yourself, invalid role
- Import of `.md` and `.docx` with formatting preserved, unsupported types (415), oversized files (413), and corrupt `.docx` files (422)
- Auth: no session, forged cookie, unknown account
- Deleting a document removes its shares; Vercel URL rewriting is handled

The UI flows were also checked end to end in a real browser (Playwright), on both the local server and the bundled Vercel function talking to a libSQL server over HTTP: create and format, reload, share, viewer read-only mode, upgrade to editor, two-user conflict, denied access, and imports. That script isn't part of the repo; see the architecture note for what I'd add next.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design decisions and trade-offs.
