import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

export type Role = "owner" | "editor" | "viewer";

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

/** Opens (and migrates + seeds) the database. Pass ":memory:" for tests. */
export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  for (const sql of MIGRATIONS) db.exec(sql);

  const insertUser = db.prepare(
    "INSERT INTO users (id, email, name) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
  );
  for (const u of SEED_USERS) insertUser.run(u.id, u.email, u.name);
  return db;
}

/** Runs fn inside a transaction. node:sqlite has no helper for this. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
