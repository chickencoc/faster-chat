import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dbUtils } from "../lib/db.js";
import { FILE_CONFIG } from "../lib/fileUtils.js";
import {
  createTestApp,
  db,
  makeRequest,
  resetDatabase,
  seedAdminUser,
  seedMemberUser,
} from "./helpers.js";

describe("published HTML sites", () => {
  let app, owner, other, fileId;
  const saved = [];
  const source = '<!doctype html><h1>Owner content</h1><script>document.title="demo"</script>';

  async function file(name, mime = "text/html", userId = owner.user.id) {
    const id = randomUUID();
    const location = path.join(FILE_CONFIG.UPLOAD_DIR, id);
    await writeFile(location, source);
    saved.push(location);
    dbUtils.createFile(id, userId, name, id, "server/data/uploads/" + id, mime, source.length);
    return id;
  }

  const request = (method, url, cookie, body) => makeRequest(app, method, url, { cookie, body });
  const create = (id = fileId, cookie = owner.cookie) =>
    request("POST", "/api/sites", cookie, { fileId: id });
  const list = async (cookie = owner.cookie) =>
    (await (await request("GET", "/api/sites", cookie)).json()).sites;
  const publish = (site, isPublic, cookie = owner.cookie) =>
    request("PATCH", "/api/sites/" + site.id, cookie, { isPublic });
  const visit = (site, cookie) => request("GET", "/_/sites/" + site.slug, cookie);
  const login = (site, username = "member", password = "member123") =>
    request("POST", "/api/auth/login", null, { username, password, site: site.slug });
  const siteCookie = async (site) => (await login(site)).headers.get("set-cookie").split(";")[0];

  beforeEach(async () => {
    resetDatabase();
    app = createTestApp();
    other = await seedAdminUser(app);
    owner = await seedMemberUser(app, other.cookie);
    await mkdir(FILE_CONFIG.UPLOAD_DIR, { recursive: true });
    fileId = await file("report.html");
  });

  afterEach(async () => {
    for (const location of saved.splice(0)) {
      await rm(location, { force: true });
    }
  });

  test("only the owner can create, view or manage a private site", async () => {
    expect((await request("GET", "/api/sites")).status).toBe(401);
    expect((await request("POST", "/api/sites", null, { fileId })).status).toBe(401);
    expect((await create(fileId, other.cookie)).status).toBe(404);
    expect((await create(await file("notes.txt", "text/plain"))).status).toBe(400);
    const response = await create();
    expect(response.status).toBe(201);
    const site = await response.json();
    expect(site).toMatchObject({ slug: "report", isPublic: false, filename: "report.html" });
    expect(await list(other.cookie)).toEqual([]);
    for (const cookie of [undefined, other.cookie, owner.cookie]) {
      const result = await visit(site, cookie);
      expect(result.status).toBe(302);
      expect(result.headers.get("location")).toBe("/login?site=report");
      expect(await result.text()).not.toContain("Owner content");
    }
    expect((await publish(site, true, other.cookie)).status).toBe(404);
    expect((await request("DELETE", "/api/sites/" + site.id, other.cookie)).status).toBe(404);
    expect((await publish(site, "false")).status).toBe(400);
    expect((await list())[0].totalVisits).toBe(0);
    const page = await visit(site, await siteCookie(site));
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toContain("no-store");
    expect(page.headers.get("content-security-policy")).toContain("sandbox allow-scripts;");
    expect(page.headers.get("content-security-policy")).not.toContain("allow-same-origin");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(await page.text()).toContain("Owner content");
  });

  test("site login is independent from chat and covers only the same publisher's sites", async () => {
    const site = await (await create()).json();
    const second = await (await create(await file("second.html"))).json();
    const otherFile = await file("other.html", "text/html", other.user.id);
    const unrelated = await (await create(otherFile, other.cookie)).json();
    const wrong = await login(site, "admin", "adminpassword123");
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get("set-cookie")).toBeNull();
    const right = await login(site);
    expect(right.status).toBe(200);
    const cookie = right.headers.get("set-cookie");
    expect(cookie).toMatch(/^site_session=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/_/sites/");
    expect(cookie).toContain("Max-Age=2592000");
    const session = cookie.split(";")[0];
    expect((await request("GET", "/api/sites", session)).status).toBe(401);
    const asChat = session.replace(/^site_session=/, "session=");
    expect((await request("GET", "/api/auth/session", asChat)).status).toBe(401);
    expect((await visit(site, "site_" + owner.cookie)).status).toBe(302);
    expect((await visit(site, session)).status).toBe(200);
    expect((await visit(second, session)).status).toBe(200);
    expect((await visit(unrelated, session)).status).toBe(302);
    await request("POST", "/api/auth/logout", owner.cookie);
    expect((await visit(site, session)).status).toBe(200);
  });

  test("changing the publisher password revokes outstanding site sessions", async () => {
    const site = await (await create()).json();
    const session = await siteCookie(site);
    const change = await request("PUT", "/api/auth/change-password", owner.cookie, {
      currentPassword: "member123",
      newPassword: "member456",
    });
    expect(change.status).toBe(200);
    expect((await visit(site, session)).status).toBe(302);
  });

  test("site sessions expire 30 days after login even if recently used", async () => {
    const site = await (await create()).json();
    const session = await siteCookie(site);
    const row = db.query("SELECT * FROM site_sessions WHERE user_id = ?").get(owner.user.id);
    expect(row.id).not.toBe(session.split("=")[1]);
    expect(row.expires_at - row.created_at).toBe(30 * 86400000);
    dbUtils.cleanExpiredSessions();
    expect((await visit(site, session)).status).toBe(200);
    db.query("UPDATE site_sessions SET expires_at = ? WHERE id = ?").run(Date.now(), row.id);
    expect((await visit(site, session)).status).toBe(302);
    dbUtils.cleanExpiredSessions();
    expect(db.query("SELECT * FROM site_sessions WHERE id = ?").get(row.id)).toBeNull();
    expect((await request("GET", "/api/sites", owner.cookie)).status).toBe(200);
  });

  test("English addresses are unique and creating a site twice is idempotent", async () => {
    const a = await (await create()).json();
    const b = await (await create(await file("report.html"))).json();
    const c = await (
      await create(await file("제품 소개 페이지.htm", "application/octet-stream"))
    ).json();
    expect(a.id).toBe((await (await create()).json()).id);
    expect(new Set([a.slug, b.slug, c.slug]).size).toBe(3);
    for (const site of [a, b, c]) {
      expect(site.slug).toMatch(/^[A-Za-z0-9_-]+$/);
    }
    expect((await list()).length).toBe(3);
    expect((await request("GET", "/_/sites/unknown.html")).status).toBe(404);
  });

  test("per-site counts include successful page loads only and respect visibility changes", async () => {
    const site = await (await create()).json();
    expect((await publish(site, true)).ok).toBe(true);
    const first = await visit(site);
    expect(first.status).toBe(200);
    const visitor = first.headers.get("set-cookie").split(";")[0];
    expect((await visit(site, visitor)).status).toBe(200);
    expect((await visit(site)).status).toBe(200);
    await request("HEAD", "/_/sites/" + site.slug);
    expect((await list())[0]).toMatchObject({ uniqueVisitors: 2, totalVisits: 3, isPublic: true });
    expect((await publish(site, false)).ok).toBe(true);
    expect((await visit(site, visitor)).status).toBe(302);
    expect((await list())[0].totalVisits).toBe(3);
    const response = await request("DELETE", "/api/sites/" + site.id, owner.cookie);
    expect(response.ok).toBe(true);
    expect((await visit(site)).status).toBe(404);
    expect(dbUtils.getFileById(fileId)).toBeTruthy();
    expect(db.query("SELECT COUNT(*) AS n FROM site_visitors").get().n).toBe(0);
  });

  test("the original stays protected until the site is deleted, even when private", async () => {
    const site = await (await create()).json();
    const files = await (await request("GET", "/api/files", owner.cookie)).json();
    expect(files.files[0].siteSlug).toBe(site.slug);
    const removeFile = () => request("DELETE", "/api/files/" + fileId, owner.cookie);
    expect((await removeFile()).status).toBe(409);
    await publish(site, true);
    expect((await removeFile()).status).toBe(409);
    expect((await visit(site)).status).toBe(200);
    expect((await request("DELETE", "/api/sites/" + site.id, owner.cookie)).ok).toBe(true);
    expect((await visit(site)).status).toBe(404);
    expect((await removeFile()).ok).toBe(true);
    expect(await list()).toEqual([]);
  });

  test("a missing source does not count as a visit or allow site creation", async () => {
    const site = await (await create()).json();
    await publish(site, true);
    await rm(saved[0]);
    expect((await visit(site)).status).toBe(404);
    expect((await list())[0]).toMatchObject({ uniqueVisitors: 0, totalVisits: 0 });
    expect((await create()).status).toBe(404);
  });

  test("deleting a user also removes that user's sites and visitor records", async () => {
    const site = await (await create()).json();
    await siteCookie(site);
    await publish(site, true);
    await visit(site);
    dbUtils.deleteUser(owner.user.id);
    expect((await visit(site)).status).toBe(404);
    expect(db.query("SELECT COUNT(*) AS n FROM site_sessions").get().n).toBe(0);
    expect(db.query("SELECT COUNT(*) AS n FROM site_visitors").get().n).toBe(0);
  });
});
