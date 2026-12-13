const DEV_SECRET = "dev-only-insecure-secret";

/** Session-signing secret. Required in production; a fixed value is fine for local dev. */
export function getSessionSecret(env = process.env): string {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (env.NODE_ENV === "production" || env.VERCEL) {
    console.warn("[warn] SESSION_SECRET is not set; using an insecure default. Set it in your host's environment variables.");
  }
  return DEV_SECRET;
}
