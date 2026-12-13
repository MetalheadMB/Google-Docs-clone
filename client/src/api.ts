export type Role = "owner" | "editor" | "viewer";

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface DocSummary {
  id: string;
  title: string;
  updatedAt: string;
  owner: { name: string; email: string };
  role: Role;
  shareCount?: number;
}

export interface Share {
  userId: string;
  name: string;
  email: string;
  role: "viewer" | "editor";
}

export interface Doc {
  id: string;
  title: string;
  contentHtml: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  owner: User;
  role: Role;
  shares?: Share[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: any,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, "network_error", "Can't reach the server. Check your connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? `Request failed (${res.status})`, e.details);
  }
  return data as T;
}

export const api = {
  users: () => call<{ users: User[] }>("GET", "/api/users"),
  me: () => call<{ user: User }>("GET", "/api/auth/me"),
  login: (email: string) => call<{ user: User }>("POST", "/api/auth/login", { email }),
  logout: () => call<void>("POST", "/api/auth/logout"),

  listDocs: () => call<{ owned: DocSummary[]; shared: DocSummary[] }>("GET", "/api/documents"),
  createDoc: () => call<{ document: Doc }>("POST", "/api/documents", {}),
  getDoc: (id: string) => call<{ document: Doc }>("GET", `/api/documents/${id}`),
  updateDoc: (id: string, patch: { title?: string; contentHtml?: string; baseVersion: number }) =>
    call<{ document: Doc }>("PATCH", `/api/documents/${id}`, patch),
  deleteDoc: (id: string) => call<void>("DELETE", `/api/documents/${id}`),
  importFile: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return call<{ document: Doc }>("POST", "/api/documents/import", form);
  },

  share: (id: string, email: string, role: "viewer" | "editor") =>
    call<{ document: Doc }>("POST", `/api/documents/${id}/shares`, { email, role }),
  updateShare: (id: string, userId: string, role: "viewer" | "editor") =>
    call<{ document: Doc }>("PATCH", `/api/documents/${id}/shares/${userId}`, { role }),
  unshare: (id: string, userId: string) => call<{ document: Doc }>("DELETE", `/api/documents/${id}/shares/${userId}`),
};

export const UPLOAD_ACCEPT = ".txt,.md,.docx";
export const UPLOAD_HINT = "Imports .txt, .md and .docx files up to 2 MB as a new document.";

export function timeAgo(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
