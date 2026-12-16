import { createHash, randomBytes, randomInt } from "node:crypto";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export function newSiteKey(db) {
  const exists = db.query("SELECT 1 FROM sites WHERE site_key = ?");
  let key;
  do {
    key = Array.from({ length: 7 }, () => alphabet[randomInt(alphabet.length)]).join("");
  } while (exists.get(key));
  return key;
}

export function sitePath(site) {
  return `/_/sites/${site.siteKey}/${site.slug}`;
}

function siteName(filename) {
  const stem = filename.replace(/\.html?$/i, "");
  const clean = /^[\x20-\x7e]+$/.test(stem)
    ? stem
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .slice(0, 90)
        .replace(/^[._-]+|[._-]+$/g, "")
    : "";
  return clean || "site-" + randomBytes(6).toString("hex");
}

const siteFields = `
  s.id, s.slug, s.site_key AS siteKey, s.file_id AS fileId, f.filename, s.is_public AS isPublic,
  s.created_at AS createdAt, s.total_visits AS totalVisits,
  (SELECT COUNT(*) FROM site_visitors WHERE site_id = s.id) AS uniqueVisitors
`;

function details(row) {
  return { ...row, path: sitePath(row), isPublic: Boolean(row.isPublic) };
}

export function createSiteUtils({ db }) {
  return {
    getSites(userId) {
      return db
        .query(
          `SELECT ${siteFields} FROM sites s JOIN files f ON f.id = s.file_id
        WHERE f.user_id = ? ORDER BY s.id DESC`
        )
        .all(userId)
        .map(details);
    },

    getSiteByKey(key) {
      return db
        .query(
          `SELECT s.id, s.slug, s.site_key AS siteKey, s.is_public, f.user_id
        FROM sites s JOIN files f ON f.id = s.file_id WHERE s.site_key = ?`
        )
        .get(key);
    },

    createSite(file) {
      return db
        .transaction(() => {
          const find = db.query(`SELECT ${siteFields} FROM sites s JOIN files f ON f.id = s.file_id
          WHERE s.file_id = ? AND f.user_id = ?`);
          const existing = find.get(file.id, file.user_id);
          if (existing) {
            return { site: details(existing), created: false };
          }
          let slug = siteName(file.filename);
          while (db.query("SELECT 1 FROM sites WHERE slug = ?").get(slug)) {
            slug = "site-" + randomBytes(6).toString("hex");
          }
          const inserted = db
            .query(
              `INSERT INTO sites (file_id, slug, site_key, created_at)
          SELECT id, ?, ?, ? FROM files WHERE id = ? AND user_id = ?`
            )
            .run(slug, newSiteKey(db), Date.now(), file.id, file.user_id);
          if (!inserted.changes) {
            return null;
          }
          return { site: details(find.get(file.id, file.user_id)), created: true };
        })
        .immediate();
    },

    setSiteVisibility(id, userId, isPublic) {
      return (
        db
          .query(
            `UPDATE sites SET is_public = ? WHERE id = ?
        AND file_id IN (SELECT id FROM files WHERE user_id = ?)`
          )
          .run(Number(isPublic), id, userId).changes > 0
      );
    },

    deleteSite(id, userId) {
      return (
        db
          .query(
            `DELETE FROM sites WHERE id = ?
        AND file_id IN (SELECT id FROM files WHERE user_id = ?)`
          )
          .run(id, userId).changes > 0
      );
    },

    recordSiteVisit(siteId, visitorId, isOwner) {
      const hash = createHash("sha256")
        .update(siteId + ":" + visitorId)
        .digest("hex");
      return db.transaction(() => {
        const updated = db
          .query(
            `UPDATE sites SET total_visits = total_visits + 1
          WHERE id = ? AND (is_public = 1 OR ? = 1)`
          )
          .run(siteId, Number(isOwner));
        if (!updated.changes) {
          return false;
        }
        db.query("INSERT OR IGNORE INTO site_visitors (site_id, visitor_hash) VALUES (?, ?)").run(
          siteId,
          hash
        );
        return true;
      })();
    },
  };
}
