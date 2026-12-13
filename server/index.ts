import express from "express";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDb } from "./db.ts";
import { createApp } from "./app.ts";
import { errorHandler } from "./errors.ts";

const isProd = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 3001);
const dbPath = process.env.DB_PATH ?? resolve("data/ajaia-docs.db");

let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  if (isProd) console.warn("[warn] SESSION_SECRET is not set; using an insecure default. Set it in your host's env vars.");
  sessionSecret = "dev-only-insecure-secret";
}

const db = openDb(dbPath);
const app = createApp({ db, sessionSecret });

// In production the API also serves the built React app (one service to deploy).
const clientDir = resolve("dist/client");
if (existsSync(clientDir)) {
  app.use(express.static(clientDir, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(clientDir, "index.html")));
  app.use(errorHandler);
}

app.listen(port, () => {
  console.log(`Ajaia Docs listening on http://localhost:${port} (db: ${dbPath})`);
});
