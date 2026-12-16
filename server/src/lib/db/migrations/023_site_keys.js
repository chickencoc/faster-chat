import { newSiteKey } from "../sites.js";

export const migration = {
  id: 23,
  up(database) {
    database.exec(`
      ALTER TABLE sites ADD COLUMN site_key TEXT;
      CREATE UNIQUE INDEX idx_sites_key ON sites(site_key);
    `);
    const update = database.query("UPDATE sites SET site_key = ? WHERE id = ?");
    for (const { id } of database.query("SELECT id FROM sites").all()) {
      update.run(newSiteKey(database), id);
    }
  },
};
