/**
 * Storage layer. The app talks to a tiny async `Sql` interface with two drivers:
 *
 *  - nodeSqliteDriver: Node's built-in SQLite, a local file (or :memory: in tests).
 *    Used for local dev, tests and Docker/Render. Needs no account or native build.
 *  - libsqlDriver: a libSQL client, i.e. Turso over HTTP. Used on Vercel, where
 *    functions have no persistent disk. Selected when TURSO_DATABASE_URL is set.
 *
 * Both speak the same SQLite dialect, so the schema and queries are shared.
 */

export type Role = "owner" | "editor" | "viewer";
export type Arg = string | number | null;

export interface UserRow {
  id: string;
  email: string;
  name: string;
}

export interface DocumentRow {
  id: string;
  owner_id: string;
  title: string;
  content_html: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface Sql {
  all<T>(sql: string, args?: Arg[]): Promise<T[]>;
  get<T>(sql: string, args?: Arg[]): Promise<T | undefined>;
  run(sql: string, args?: Arg[]): Promise<{ changes: number }>;
  /** Runs statements atomically (all or nothing). */
  batch(statements: Array<{ sql: string; args?: Arg[] }>): Promise<void>;
}

/** Demo accounts. Auth is mocked (see ARCHITECTURE.md), so these are the only users. */
export const SEED_USERS: UserRow[] = [
  { id: "u_alice", email: "alice@ajaia.dev", name: "Alice Chen" },
  { id: "u_bob", email: "bob@ajaia.dev", name: "Bob Okafor" },
  { id: "u_carol", email: "carol@ajaia.dev", name: "Carol Singh" },
];

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS users (
     id    TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     name  TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS documents (
     id           TEXT PRIMARY KEY,
     owner_id     TEXT NOT NULL REFERENCES users(id),
     title        TEXT NOT NULL,
     content_html TEXT NOT NULL DEFAULT '',
     version      INTEGER NOT NULL DEFAULT 1,
     created_at   TEXT NOT NULL,
     updated_at   TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_id)`,
  `CREATE TABLE IF NOT EXISTS document_shares (
     document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
     user_id     TEXT NOT NULL REFERENCES users(id),
     role        TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
     created_at  TEXT NOT NULL,
     PRIMARY KEY (document_id, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_shares_user ON document_shares(user_id)`,
];

/** Creates tables if missing and seeds the demo users. Safe to run on every boot. */
export async function migrate(sql: Sql): Promise<void> {
  await sql.batch([
    ...MIGRATIONS.map((s) => ({ sql: s })),
    ...SEED_USERS.map((u) => ({
      sql: "INSERT INTO users (id, email, name) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
      args: [u.id, u.email, u.name],
    })),
  ]);
}

// ---- driver: Node's built-in SQLite ----------------------------------------------

export async function nodeSqliteDriver(path: string): Promise<Sql> {
  const { DatabaseSync } = await import("node:sqlite");
  if (path !== ":memory:") {
    const { mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");

  const cache = new Map<string, ReturnType<typeof db.prepare>>();
  const stmt = (s: string) => {
    let p = cache.get(s);
    if (!p) cache.set(s, (p = db.prepare(s)));
    return p;
  };

  return {
    async all<T>(s: string, args: Arg[] = []) {
      return stmt(s).all(...args) as unknown as T[];
    },
    async get<T>(s: string, args: Arg[] = []) {
      return stmt(s).get(...args) as unknown as T | undefined;
    },
    async run(s: string, args: Arg[] = []) {
      return { changes: Number(stmt(s).run(...args).changes) };
    },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        for (const st of statements) stmt(st.sql).run(...(st.args ?? []));
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

// ---- driver: libSQL / Turso -------------------------------------------------------

/** The subset of @libsql/client's Client that we use (same for its node and web builds). */
export interface LibsqlClient {
  execute(stmt: { sql: string; args: Arg[] }): Promise<{ columns: string[]; rows: ArrayLike<unknown>[]; rowsAffected: number }>;
  batch(stmts: Array<{ sql: string; args: Arg[] }>, mode: "write"): Promise<unknown>;
}

export function libsqlDriver(client: LibsqlClient): Sql {
  // Convert libSQL rows to plain objects keyed by column name.
  const toObjects = (r: { columns: string[]; rows: ArrayLike<unknown>[] }) =>
    r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, normalize(row[i])])));
  // INTEGER columns can come back as bigint; the app only uses small numbers.
  const normalize = (v: unknown) => (typeof v === "bigint" ? Number(v) : v);

  return {
    async all<T>(s: string, args: Arg[] = []) {
      return toObjects(await client.execute({ sql: s, args })) as T[];
    },
    async get<T>(s: string, args: Arg[] = []) {
      return toObjects(await client.execute({ sql: s, args }))[0] as T | undefined;
    },
    async run(s: string, args: Arg[] = []) {
      return { changes: (await client.execute({ sql: s, args })).rowsAffected };
    },
    async batch(statements) {
      await client.batch(statements.map((st) => ({ sql: st.sql, args: st.args ?? [] })), "write");
    },
  };
}

/** Picks the driver from the environment and migrates. */
export async function openDbFromEnv(env = process.env): Promise<Sql> {
  let sql: Sql;
  if (env.TURSO_DATABASE_URL) {
    const { createClient } = await import("@libsql/client/web");
    sql = libsqlDriver(createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN }) as unknown as LibsqlClient);
  } else if (env.VERCEL) {
    // Vercel functions have no persistent disk: refuse rather than silently lose data.
    throw new Error("TURSO_DATABASE_URL is not set. Add the Turso environment variables in your Vercel project settings.");
  } else {
    const { resolve } = await import("node:path");
    sql = await nodeSqliteDriver(env.DB_PATH ?? resolve("data/ajaia-docs.db"));
  }
  await migrate(sql);
  return sql;
}
