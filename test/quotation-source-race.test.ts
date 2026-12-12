import { expect, it } from "vitest";
import { env } from "cloudflare:test";
import app from "../src/index";
import { loginViaApi } from "./login-helper";
import { adminActor, createCustomer, createSource, firstRow } from "./billing-helpers";

it.each(["quote", "lease"])("URL reset cannot delete the ledger when a concurrent %s appears after preflight", async (race) => {
  const actor = await adminActor();
  const cookie = await loginViaApi(actor.email);
  const id = await createSource(await createCustomer(), crypto.randomUUID());
  await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,needs_review,metered_at,drive_modified_time)
    VALUES (?, 'review', 'review', 'unknown', 1, '2026-08-01', '2026-08-01')`).bind(id).run();
  const before = await firstRow<{ url: string }>("SELECT url FROM links WHERE id=?", id);
  let mutated = false;
  const d1 = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return async (statements: D1PreparedStatement[]) => {
        if (!mutated) {
          mutated = true;
          if (race === "quote") {
            await env.DB.prepare(`INSERT INTO quotes (source_link_id,rate_card_version,photo_count,video_count,bytes,amount_idr,status)
              VALUES (?,1,0,0,0,0,'draft')`).bind(id).run();
          } else {
            await env.DB.prepare("UPDATE links SET inspection_state='running',lease_owner='concurrent',lease_expires_at='2099-01-01' WHERE id=?").bind(id).run();
          }
        }
        return target.batch(statements);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const response = await app.fetch(new Request(`http://localhost/api/links/${id}`, {
    method: "PATCH", headers: { "Content-Type": "application/json", Origin: "http://localhost", cookie },
    body: JSON.stringify({ url: "https://drive.google.com/drive/folders/replacement" }),
  }), { DB: d1, SESSIONS: env.SESSIONS });
  expect(mutated).toBe(true);
  expect(response.status).toBe(409);
  expect(await firstRow("SELECT url FROM links WHERE id=?", id)).toEqual(before);
  expect(await firstRow("SELECT id FROM ledger_entries WHERE source_link_id=?", id)).not.toBeNull();
  expect(await firstRow("SELECT id FROM audit_log WHERE action='source.url_edit_reset' AND entity_id=?", String(id))).toBeNull();
});
