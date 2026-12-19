import type { D1Like } from "../license-pool.ts";

export type PilotSubmission = {
  id: string; advertiser: string; title: string; destination: string;
  slot: "article-inline" | "loop-insert" | "template-header";
  creative_data_url: string; state: "submitted" | "approved" | "rejected";
};

export const decisionSql = `UPDATE gearswipe_ad_pilot_submissions
  SET state = ?, reviewer = ?, reviewed_at = ?
  WHERE id = ? AND state = 'submitted' AND advertiser <> ?
  RETURNING id`;

export function createPilotStore(db: D1Like) {
  return {
    async list(advertiser: string) {
      return (await db.prepare(`SELECT id, advertiser, title, destination, slot, state
        FROM gearswipe_ad_pilot_submissions WHERE advertiser = ? ORDER BY created_at DESC LIMIT 20`)
        .bind(advertiser).all<Omit<PilotSubmission, "creative_data_url">>()).results;
    },
    async get(id: string, advertiser: string) {
      return db.prepare("SELECT * FROM gearswipe_ad_pilot_submissions WHERE id = ? AND advertiser = ?")
        .bind(id, advertiser).first<PilotSubmission>();
    },
    async submit(item: Omit<PilotSubmission, "state">, at: number) {
      await db.prepare(`INSERT INTO gearswipe_ad_pilot_submissions
        (id, advertiser, title, destination, slot, creative_data_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(item.id, item.advertiser, item.title, item.destination,
          item.slot, item.creative_data_url, at).run();
    },
    async decide(id: string, reviewer: string, state: "approved" | "rejected", at: number) {
      return !!(await db.prepare(decisionSql).bind(state, reviewer, at, id, reviewer).first<{id: string}>());
    },
  };
}
