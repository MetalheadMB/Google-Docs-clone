import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { createClient } from "@libsql/client";
import { libsqlDriver, migrate, nodeSqliteDriver, type LibsqlClient, type Sql } from "./db.ts";
import { createApp } from "./app.ts";
import { textToHtml } from "./importers.ts";
import { restoreOriginalUrl } from "./vercel.ts";

/**
 * The whole suite runs twice: once on Node's built-in SQLite (local dev, Docker)
 * and once on the libSQL client that Vercel deploys use with Turso.
 */
const drivers: Array<[string, () => Promise<Sql>]> = [
  ["node:sqlite", () => nodeSqliteDriver(":memory:")],
  ["libsql (Turso)", async () => libsqlDriver(createClient({ url: ":memory:" }) as unknown as LibsqlClient)],
];

let app: ReturnType<typeof createApp>;

describe.each(drivers)("API on %s", (_name, makeDriver) => {
beforeEach(async () => {
  const sql = await makeDriver();
  await migrate(sql);
  app = createApp({ sql, sessionSecret: "test-secret" });
});

/** Signs in as a seeded user and returns an agent that keeps the session cookie. */
async function signIn(email: string) {
  const agent = request.agent(app);
  await agent.post("/api/auth/login").send({ email }).expect(200);
  return agent;
}

describe("auth", () => {
  it("rejects document access without a session", async () => {
    await request(app).get("/api/documents").expect(401);
  });

  it("rejects a forged session cookie", async () => {
    await request(app).get("/api/documents").set("Cookie", "ajaia_sid=u_alice.forged").expect(401);
  });

  it("rejects unknown accounts", async () => {
    await request(app).post("/api/auth/login").send({ email: "mallory@evil.dev" }).expect(401);
  });
});

describe("documents", () => {
  it("creates, renames, edits and reopens a document with formatting intact", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const created = await alice.post("/api/documents").send({}).expect(201);
    const { id, version } = created.body.document;
    expect(created.body.document.title).toBe("Untitled document");

    const html = "<h1>Plan</h1><p><strong>Bold</strong> <em>it</em> <u>under</u></p><ul><li>one</li></ul><ol><li>two</li></ol>";
    const saved = await alice
      .patch(`/api/documents/${id}`)
      .send({ title: "Q1 plan", contentHtml: html, baseVersion: version })
      .expect(200);
    expect(saved.body.document.version).toBe(version + 1);

    const reopened = await alice.get(`/api/documents/${id}`).expect(200);
    expect(reopened.body.document.title).toBe("Q1 plan");
    expect(reopened.body.document.contentHtml).toBe(html);
  });

  it("strips scripts and event handlers from saved content", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const { body } = await alice.post("/api/documents").send({}).expect(201);
    const res = await alice
      .patch(`/api/documents/${body.document.id}`)
      .send({ contentHtml: '<p onclick="steal()">hi<script>alert(1)</script><img src=x onerror=alert(1)></p>', baseVersion: 1 })
      .expect(200);
    expect(res.body.document.contentHtml).toBe("<p>hi</p>");
  });

  it("rejects an empty title and a stale save", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const { body } = await alice.post("/api/documents").send({}).expect(201);
    const id = body.document.id;

    const bad = await alice.patch(`/api/documents/${id}`).send({ title: "   ", baseVersion: 1 }).expect(400);
    expect(bad.body.error.code).toBe("validation_error");

    await alice.patch(`/api/documents/${id}`).send({ contentHtml: "<p>v2</p>", baseVersion: 1 }).expect(200);
    const conflict = await alice.patch(`/api/documents/${id}`).send({ contentHtml: "<p>stale</p>", baseVersion: 1 }).expect(409);
    expect(conflict.body.error.code).toBe("version_conflict");
    expect(conflict.body.error.details.document.contentHtml).toBe("<p>v2</p>");
  });
});

describe("sharing", () => {
  it("separates owned and shared docs and enforces viewer vs editor access", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const bob = await signIn("bob@ajaia.dev");
    const carol = await signIn("carol@ajaia.dev");

    const { body } = await alice.post("/api/documents").send({ title: "Roadmap" }).expect(201);
    const id = body.document.id;

    // Before sharing, Bob can't even tell the document exists.
    await bob.get(`/api/documents/${id}`).expect(404);

    await alice.post(`/api/documents/${id}/shares`).send({ email: "bob@ajaia.dev", role: "viewer" }).expect(201);

    const bobList = await bob.get("/api/documents").expect(200);
    expect(bobList.body.owned).toHaveLength(0);
    expect(bobList.body.shared).toMatchObject([{ id, title: "Roadmap", role: "viewer", owner: { name: "Alice Chen" } }]);
    const aliceList = await alice.get("/api/documents").expect(200);
    expect(aliceList.body.owned).toMatchObject([{ id, role: "owner", shareCount: 1 }]);

    // Viewer can read but not write, and can't reshare.
    await bob.get(`/api/documents/${id}`).expect(200);
    await bob.patch(`/api/documents/${id}`).send({ contentHtml: "<p>x</p>", baseVersion: 1 }).expect(403);
    await bob.post(`/api/documents/${id}/shares`).send({ email: "carol@ajaia.dev", role: "editor" }).expect(403);

    // Upgrade to editor: Bob can now save, but still can't delete or manage sharing.
    await alice.patch(`/api/documents/${id}/shares/u_bob`).send({ role: "editor" }).expect(200);
    await bob.patch(`/api/documents/${id}`).send({ contentHtml: "<p>Bob was here</p>", baseVersion: 1 }).expect(200);
    await bob.delete(`/api/documents/${id}`).expect(403);

    // Carol was never invited.
    await carol.get(`/api/documents/${id}`).expect(404);

    // Revoking removes access.
    await alice.delete(`/api/documents/${id}/shares/u_bob`).expect(200);
    await bob.get(`/api/documents/${id}`).expect(404);
  });

  it("validates share targets", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const { body } = await alice.post("/api/documents").send({}).expect(201);
    const id = body.document.id;
    await alice.post(`/api/documents/${id}/shares`).send({ email: "nobody@ajaia.dev", role: "viewer" }).expect(404);
    await alice.post(`/api/documents/${id}/shares`).send({ email: "alice@ajaia.dev", role: "viewer" }).expect(400);
    await alice.post(`/api/documents/${id}/shares`).send({ email: "bob@ajaia.dev", role: "admin" }).expect(400);
  });
});

describe("file import", () => {
  it("turns a markdown file into a new formatted document", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const md = "# Meeting notes\n\nWe agreed on **three** things:\n\n- ship\n- test\n- *celebrate*\n";
    const res = await alice
      .post("/api/documents/import")
      .attach("file", Buffer.from(md), "meeting-notes.md")
      .expect(201);
    expect(res.body.document.title).toBe("meeting-notes");
    expect(res.body.document.contentHtml).toContain("<h1>Meeting notes</h1>");
    expect(res.body.document.contentHtml).toContain("<strong>three</strong>");
    expect(res.body.document.contentHtml).toContain("<li><em>celebrate</em></li>");
  });

  it("rejects unsupported and oversized files", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const pdf = await alice.post("/api/documents/import").attach("file", Buffer.from("%PDF-1.4"), "report.pdf").expect(415);
    expect(pdf.body.error.code).toBe("unsupported_file_type");
    await alice
      .post("/api/documents/import")
      .attach("file", Buffer.alloc(2 * 1024 * 1024 + 1, "a"), "huge.txt")
      .expect(413);
  });

});

describe("docx import", () => {
  it("keeps headings, bold, italic, underline and both list types from a Word file", async () => {
    const { readFileSync } = await import("node:fs");
    const alice = await signIn("alice@ajaia.dev");
    const res = await alice
      .post("/api/documents/import")
      .attach("file", readFileSync(new URL("../samples/launch-checklist.docx", import.meta.url)), "launch-checklist.docx")
      .expect(201);
    const html: string = res.body.document.contentHtml;
    expect(html).toContain("<h1>Launch checklist</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<u>underlined</u>");
    expect(html).toMatch(/<ul>.*Design review.*<\/ul>/);
    expect(html).toMatch(/<ol>.*Freeze scope.*<\/ol>/);
  });

  it("rejects a file that only pretends to be .docx", async () => {
    const alice = await signIn("alice@ajaia.dev");
    const res = await alice.post("/api/documents/import").attach("file", Buffer.from("not a zip"), "fake.docx").expect(422);
    expect(res.body.error.code).toBe("unreadable_file");
  });
});

it("deletes a document together with its shares", async () => {
  const alice = await signIn("alice@ajaia.dev");
  const bob = await signIn("bob@ajaia.dev");
  const { body } = await alice.post("/api/documents").send({ title: "Temp" }).expect(201);
  await alice.post(`/api/documents/${body.document.id}/shares`).send({ email: "bob@ajaia.dev", role: "editor" }).expect(201);
  await alice.delete(`/api/documents/${body.document.id}`).expect(204);
  await alice.get(`/api/documents/${body.document.id}`).expect(404);
  expect((await bob.get("/api/documents").expect(200)).body.shared).toHaveLength(0);
});
});

describe("helpers", () => {
  it("converts plain text paragraphs and escapes markup", () => {
    expect(textToHtml("Hello <b>world</b>\nline two\n\nNext para")).toBe(
      "<p>Hello &lt;b&gt;world&lt;/b&gt;<br>line two</p><p>Next para</p>",
    );
  });

  it("restores the original /api path on Vercel whichever URL the function sees", () => {
    expect(restoreOriginalUrl("/api?__path=documents/abc/shares")).toBe("/api/documents/abc/shares");
    expect(restoreOriginalUrl("/api/documents/abc?__path=documents/abc")).toBe("/api/documents/abc");
    expect(restoreOriginalUrl("/api/users")).toBe("/api/users");
    expect(restoreOriginalUrl("/api?__path=documents&x=1")).toBe("/api/documents?x=1");
  });
});

describe("environment", () => {
  it("refuses to fall back to a local file on Vercel", async () => {
    const { openDbFromEnv } = await import("./db.ts");
    await expect(openDbFromEnv({ VERCEL: "1" })).rejects.toThrow(/TURSO_DATABASE_URL/);
  });
});
