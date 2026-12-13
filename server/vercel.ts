/**
 * Vercel entry point. scripts/build-vercel.mjs bundles this file (and all its
 * dependencies) into one serverless function that handles every /api/* request.
 * The static React app is served by Vercel's CDN, not by Express.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { openDbFromEnv } from "./db.ts";
import { createApp } from "./app.ts";
import { getSessionSecret } from "./config.ts";

let appPromise: Promise<ReturnType<typeof createApp>> | undefined;

function getApp() {
  // Created once per warm instance; migrations are idempotent and cheap.
  appPromise ??= openDbFromEnv().then((sql) => createApp({ sql, sessionSecret: getSessionSecret() }));
  appPromise.catch(() => (appPromise = undefined)); // retry on the next request if the DB was unreachable
  return appPromise;
}

/**
 * Routing sends /api/<path> here as /api?__path=<path>. Depending on the
 * platform the function sees either that rewritten URL or the original one;
 * normalise to the original so Express routes match either way.
 */
export function restoreOriginalUrl(url: string): string {
  const [pathname, query = ""] = url.split("?");
  const params = new URLSearchParams(query);
  const rewritten = params.get("__path");
  params.delete("__path");
  const rest = params.toString();
  const path = pathname.startsWith("/api/") || rewritten === null ? pathname : `/api/${rewritten}`;
  return rest ? `${path}?${rest}` : path;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  req.url = restoreOriginalUrl(req.url ?? "/");
  try {
    const app = await getApp();
    app(req as any, res as any);
  } catch (err) {
    console.error("Failed to start:", err);
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: { code: "unavailable", message: "The database is unavailable. Try again shortly." } }));
  }
}
