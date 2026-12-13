import { createHmac, timingSafeEqual } from "node:crypto";
import type { RequestHandler, Request } from "express";
import type { Db, UserRow } from "./db.ts";
import { HttpError } from "./errors.ts";

/**
 * Mocked authentication: a user signs in by picking one of the seeded
 * accounts. The session is an HMAC-signed user id in an HttpOnly cookie, so
 * it cannot be forged from the browser, but there are no passwords. Swapping
 * in real auth (OAuth/SSO) only needs to replace login and keep `req.user`.
 */
export const SESSION_COOKIE = "ajaia_sid";

export function sign(userId: string, secret: string): string {
  const mac = createHmac("sha256", secret).update(userId).digest("base64url");
  return `${userId}.${mac}`;
}

export function verify(token: string | undefined, secret: string): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = token.slice(0, dot);
  const expected = Buffer.from(sign(userId, secret));
  const actual = Buffer.from(token);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return userId;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: UserRow;
  }
}

export function loadUser(db: Db, secret: string): RequestHandler {
  const byId = db.prepare("SELECT id, email, name FROM users WHERE id = ?");
  return (req, _res, next) => {
    const userId = verify(req.cookies?.[SESSION_COOKIE], secret);
    if (userId) req.user = byId.get(userId) as unknown as UserRow | undefined;
    next();
  };
}

export const requireUser: RequestHandler = (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, "unauthenticated", "Please sign in."));
  next();
};

export function currentUser(req: Request): UserRow {
  if (!req.user) throw new HttpError(401, "unauthenticated", "Please sign in.");
  return req.user;
}
