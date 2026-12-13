// Long-running server: local dev, `npm start`, Docker/Render. (Vercel uses server/vercel.ts.)
import express from "express";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDbFromEnv } from "./db.ts";
import { createApp } from "./app.ts";
import { errorHandler } from "./errors.ts";
import { getSessionSecret } from "./config.ts";

const port = Number(process.env.PORT ?? 3001);

const sql = await openDbFromEnv();
const app = createApp({ sql, sessionSecret: getSessionSecret() });

// In production the API also serves the built React app (one service to deploy).
const clientDir = resolve("dist/client");
if (existsSync(clientDir)) {
  app.use(express.static(clientDir, { index: false, maxAge: "1h" }));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(join(clientDir, "index.html")));
  app.use(errorHandler);
}

app.listen(port, () => {
  const where = process.env.TURSO_DATABASE_URL ? "Turso" : process.env.DB_PATH ?? "data/ajaia-docs.db";
  console.log(`Ajaia Docs listening on http://localhost:${port} (db: ${where})`);
});
