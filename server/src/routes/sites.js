import { Hono } from "hono";
import { html } from "hono/html";
import { getCookie, setCookie } from "hono/cookie";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { dbUtils } from "../lib/db.js";
import { checkStoredHtml, isHtmlFile } from "../lib/siteHtml.js";
import { AUTH } from "../lib/constants.js";
import { ensureSession } from "../middleware/auth.js";

export const sitesRouter = new Hono();
export const hostedSitesRouter = new Hono();

sitesRouter.use("*", ensureSession);
sitesRouter.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

sitesRouter.get("/", (c) => c.json({ sites: dbUtils.getSites(c.get("user").id) }));

sitesRouter.post("/", async (c) => {
  const { fileId } = z.object({ fileId: z.string().min(1) }).parse(await c.req.json());
  const file = dbUtils.getFileByIdAndUser(fileId, c.get("user").id);
  if (!file) {
    return c.json({ error: "File not found" }, 404);
  }
  if (!isHtmlFile(file.filename, file.mime_type)) {
    return c.json({ error: "Only HTML files can be published." }, 400);
  }
  const { check, missing } = await checkStoredHtml(file);
  if (!check.passed) {
    return c.json({ error: check.reason }, missing ? 404 : 422);
  }
  const result = dbUtils.createSite(file);
  if (!result) {
    return c.json({ error: "File not found" }, 404);
  }
  return c.json(result.site, result.created ? 201 : 200);
});

sitesRouter.patch("/:id", async (c) => {
  const { isPublic } = z.object({ isPublic: z.boolean() }).parse(await c.req.json());
  if (isPublic) {
    const file = dbUtils.getSiteFile(c.req.param("id"), c.get("user").id);
    if (!file) {
      return c.json({ error: "Site not found" }, 404);
    }
    const { check, missing } = await checkStoredHtml(file);
    if (!check.passed) {
      return c.json({ error: check.reason }, missing ? 404 : 422);
    }
  }
  if (!dbUtils.setSiteVisibility(c.req.param("id"), c.get("user").id, isPublic)) {
    return c.json({ error: "Site not found" }, 404);
  }
  return c.json({ isPublic });
});

sitesRouter.delete("/:id", (c) => {
  if (!dbUtils.deleteSite(c.req.param("id"), c.get("user").id)) {
    return c.json({ error: "Site not found" }, 404);
  }
  return c.json({ success: true });
});

function countVisit(c, siteId, isOwner) {
  const purpose = c.req.header("Sec-Purpose") || c.req.header("Purpose");
  if (c.req.method !== "GET" || purpose?.includes("prefetch")) {
    return true;
  }
  let visitor = getCookie(c, "site_visitor");
  if (!visitor || !z.string().uuid().safeParse(visitor).success) {
    visitor = randomUUID();
    setCookie(c, "site_visitor", visitor, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "Lax",
      path: "/_/sites/",
      maxAge: 365 * 24 * 60 * 60,
    });
  }
  return dbUtils.recordSiteVisit(siteId, visitor, isOwner);
}

hostedSitesRouter.get("/:key/:slug", async (c) => {
  c.header("Cache-Control", "private, no-store");
  const site = dbUtils.getSiteByKey(c.req.param("key"));
  if (!site || site.slug !== c.req.param("slug")) {
    return c.text("Site not found", 404);
  }
  const isOwner = dbUtils.hasSiteSession(getCookie(c, AUTH.SITE_SESSION_COOKIE), site.user_id);
  if (!site.is_public && !isOwner) {
    return c.redirect("/login/sites?s=" + site.siteKey);
  }

  const file = dbUtils.getSiteFile(site.id, site.user_id);
  const { check, bytes } = await checkStoredHtml(file);
  if (!check.passed) {
    return c.text("Site not found", 404);
  }
  const content = new TextDecoder().decode(bytes);

  if (!countVisit(c, site.id, isOwner)) {
    return c.text("Site not found", 404);
  }
  c.set("hostedSite", true);
  return c.html(
    html`<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>${site.slug}</title>
          <style>
            body {
              margin: 0;
            }
            iframe {
              display: block;
              width: 100%;
              height: 100dvh;
              border: 0;
            }
          </style>
        </head>
        <body>
          <iframe
            title="${site.slug}"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            srcdoc="${content}"></iframe>
        </body>
      </html>`
  );
});

hostedSitesRouter.get("*", (c) => c.text("Site not found", 404));
