/// <reference path="../node_modules/@cloudflare/vitest-plugin/types/cloudflare-test.d.ts" />
import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { diffPublishedRateCard, PUBLISHED_RATE_CARD } from "../src/billing/published-card";

describe("Clean initial schema (0000_init.sql)", () => {
  it("contains only the active unified tables and passes foreign_key_check", async () => {
    const tables = await env.DB.prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'
       ORDER BY name`,
    ).all<{ name: string }>();

    expect(tables.results.map((t) => t.name)).toEqual([
      "audit_log",
      "ledger_entries",
      "links",
      "payment_sessions",
      "payments",
      "quotes",
      "rate_cards",
      "upload_progress",
      "users",
    ]);

    const fkCheck = await env.DB.prepare("PRAGMA foreign_key_check").all();
    expect(fkCheck.results).toEqual([]);
  });

  it("seeds rate_cards v1 in sync with PUBLISHED_RATE_CARD", async () => {
    const cards = await env.DB.prepare("SELECT * FROM rate_cards ORDER BY version ASC").all<{
      version: number;
      per_gb_idr: number;
      min_order_idr: number;
    }>();

    expect(cards.results).toHaveLength(1);
    const v1 = cards.results[0];
    expect(v1.version).toBe(1);
    expect(v1.per_gb_idr).toBe(5_000);
    expect(v1.min_order_idr).toBe(10_000);

    const sync = diffPublishedRateCard(
      {
        perGbIdr: v1.per_gb_idr,
        minOrderIdr: v1.min_order_idr,
      },
      PUBLISHED_RATE_CARD,
    );
    expect(sync).toEqual({ inSync: true, diffs: [] });
  });

  it("enforces core triggers and source-only ops CHECK constraints", async () => {
    // Only one admin allowed.
    await expect(
      env.DB.prepare(
        "INSERT INTO users (email, name, role) VALUES ('second-admin@gpot.test', 'Admin 2', 'admin')",
      ).run(),
    ).rejects.toThrow();

    // User role is immutable.
    const cust = await env.DB.prepare(
      "INSERT INTO users (email, name, role) VALUES ('schema-cust@gpot.test', 'Schema Cust', 'customer') RETURNING id",
    ).first<{ id: number }>();
    await expect(
      env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(cust!.id).run(),
    ).rejects.toThrow(/role is immutable/);

    // Source link creation & append-only no-delete trigger.
    const src = await env.DB.prepare(
      `INSERT INTO links (type, url, title, status, customer_id)
       VALUES ('source', 'https://drive.google.com/drive/folders/schema-test', 'Schema Test', 'backing_up', ?)
       RETURNING id`,
    )
      .bind(cust!.id)
      .first<{ id: number }>();
    await expect(
      env.DB.prepare("DELETE FROM links WHERE id = ?").bind(src!.id).run(),
    ).rejects.toThrow(/append-only/);

    // broken_link_report_note cannot be set without broken_link_reported_at.
    await expect(
      env.DB.prepare("UPDATE links SET broken_link_report_note = 'orphan note' WHERE id = ?")
        .bind(src!.id)
        .run(),
    ).rejects.toThrow();

    // gp_share rows reject archived_at and broken_link_reported_at.
    await expect(
      env.DB.prepare(
        `INSERT INTO links (type, url, title, source_link_id, archived_at)
         VALUES ('gp_share', 'https://photos.app.goo.gl/bad-archive', 'Bad', ?, datetime('now'))`,
      )
        .bind(src!.id)
        .run(),
    ).rejects.toThrow();
  });
});
