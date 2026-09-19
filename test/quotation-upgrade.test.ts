import { expect, it } from "vitest";
import { env } from "cloudflare:test";
import { autoIssueQuote } from "../src/billing/quotes";
import { T0, adminActor, createCustomer, createSource, firstRow, allRows } from "./billing-helpers";

it("8.10 migrations void and audit legacy drafts without changing amounts, then permit automatic issue", async () => {
  const actor = await adminActor();
  // Reconstruct the pre-0010 tables from their actual schema, removing only
  // the new columns/triggers. This file has private D1 storage.
  const triggers = await allRows<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'ledger_%'");
  await env.DB.batch([
    ...triggers.map((t) => env.DB.prepare(`DROP TRIGGER "${t.name}"`)),
    env.DB.prepare("DROP INDEX ledger_entries_pending_poll"),
    env.DB.prepare("ALTER TABLE quotes DROP COLUMN item_breakdown_json"),
    env.DB.prepare("ALTER TABLE quotes DROP COLUMN ledger_revision"),
    env.DB.prepare("ALTER TABLE links DROP COLUMN ledger_revision"),
    env.DB.prepare("ALTER TABLE ledger_entries DROP COLUMN revision"),
    env.DB.prepare("ALTER TABLE ledger_entries DROP COLUMN metadata_polled_at"),
  ]);
  const id = await createSource(await createCustomer(), "migration");
  // Model a reachable pre-0010 state: a paid quote whose coverage was later
  // voided by billable growth. recordPayment sets billing_ok=1; the coverage
  // clear (ledgerInvalidationBatch) always sets billing_ok=0 together with
  // billing_unsettled=1, so paid + !billing_ok implies billing_unsettled=1.
  await env.DB.prepare("UPDATE links SET last_completed_inspection_at='2026-08-01 00:00:00', billing_ok=0, billing_unsettled=1 WHERE id=?").bind(id).run();
  await env.DB.prepare(`INSERT INTO ledger_entries (source_link_id,drive_file_id,file_name,mime,bytes,width,height,drive_modified_time,metered_at)
    VALUES (?, 'photo','p.jpg','image/jpeg',1000,100,100,'2026-08-01','2026-08-01 00:00:00')`).bind(id).run();
  for (const status of ["draft", "paid", "void"]) {
    await env.DB.prepare(`INSERT INTO quotes (source_link_id,rate_card_version,photo_count,video_count,bytes,amount_idr,fixed_fee_idr,items_idr,bytes_idr,status,issued_at)
      VALUES (?,4,1,0,1000,12345,45,300,12000,?,?)`).bind(id, status, status === "draft" ? null : "2026-07-01 00:00:00").run();
  }
  const before = await allRows<{ id: number; status: string; amount_idr: number; fixed_fee_idr: number; items_idr: number; bytes_idr: number }>("SELECT * FROM quotes WHERE source_link_id=? ORDER BY id", id);
  await env.DB.prepare("INSERT INTO audit_log (actor_user_id,action,entity_type,entity_id,detail) VALUES (?,'quote.create','quote',?,'{}')").bind(actor.id, String(before[0].id)).run();
  const migrations = (env as unknown as { TEST_MIGRATIONS: { name: string; queries: string[] }[] }).TEST_MIGRATIONS;
  for (const prefix of ["0010_", "0011_"]) {
    const migration = migrations.find((m) => m.name.startsWith(prefix))!;
    expect(migration).toBeDefined();
    await env.DB.batch(migration.queries.map((q) => env.DB.prepare(q)));
  }
  for (const old of before) {
    const after = await firstRow<Record<string, unknown>>("SELECT * FROM quotes WHERE id=?", old.id);
    expect(after).toMatchObject({ ...old, status: old.status === "draft" ? "void" : old.status, item_breakdown_json: null, ledger_revision: null });
  }
  const audit = await firstRow<{ detail: string; actor_user_id: number }>("SELECT detail,actor_user_id FROM audit_log WHERE action='quote.void' AND entity_id=?", String(before[0].id));
  expect(audit!.actor_user_id).toBe(actor.id);
  expect(JSON.parse(audit!.detail).migration).toBe("0010_automatic_quotation");
  expect((await autoIssueQuote(env.DB, id, { nowMs: T0, actor, trigger: "auto" })).result).toBe("issued");
  const fresh = await firstRow<{ item_breakdown_json: string; ledger_revision: number }>("SELECT * FROM quotes WHERE source_link_id=? AND status='issued'", id);
  expect(JSON.parse(fresh!.item_breakdown_json).v).toBe(2);
  expect(fresh!.ledger_revision).toBe(0); // pre-migration ledger is the baseline
});
