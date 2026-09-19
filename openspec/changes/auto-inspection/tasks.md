# Tasks: Auto Inspection

## 1. Kick helper — `src/routes/inspection.ts`

- [ ] 1.1 Export `kickSourceInspection(env: Env, sourceId: number): Promise<void>` per design D1: skip when `!oauthConfigured(env)`; skip when `resolveAdminActor` finds no admin; guarded read (`idle`, `last_completed_inspection_at IS NULL`, `status != 'cancelled'`, Drive URL prefix) returning early on any mismatch; then `advanceInspection(deps, sourceId, "inspect")` with the same deps shape as `cronAdvanceOne` (`HttpDriveClient` + `getAccessToken`, `initialSubrequests: 2`); `console.error` on `failed`/`rejected` outcomes only.

## 2. Submission hook — `src/routes/me.ts`

- [ ] 2.1 In `meRoutes.post("/sources")`, after the successful batch (row exists), fire-and-forget per design D2: `try { c.executionCtx.waitUntil(kickSourceInspection(c.env, row.id).catch(err => console.error("[auto-inspection] kick:", err))); } catch { /* no ExecutionContext — cron covers */ }`. Response body/status unchanged.

## 3. Share-creation hook — `src/routes/links.ts`

- [ ] 3.1 In `linkRoutes.post("/")`, after the successful batch when `type === "gp_share"` and `sourceLinkId !== null`, same `waitUntil` kick with `sourceLinkId` as the source id (design D3). Response unchanged.

## 4. Tests — `test/inspection-dispatch.test.ts` (extend) + HTTP-level

- [ ] 4.1 Kick runs the pass: FakeDrive root with 1 photo (+1 `videoPending` if exercising hold) → insert idle source → `await kickSourceInspection(configured, id)` → assert `drive.listCalls === 1`, `inspection_state = idle`, `last_completed_inspection_at = stamp(passStart)`, ledger row written, `inspection.complete` audit present.
- [ ] 4.2 Guards: kick is a no-op (no Drive calls, state untouched) for each of: running lease held, `failed`, completed pass exists, cancelled, non-Drive URL, OAuth unconfigured, no admin actor.
- [ ] 4.3 Customer submission triggers kick end-to-end: `SELF.fetch` `POST /api/me/sources` with FakeDrive + OAuth stubs → 201 body unchanged → flush/await the waitUntil work → source shows completed pass + issued quote via `/api/me/billing` (assert the exact pre-change response shape to prove no response regression).
- [ ] 4.4 Admin `POST /api/links` `type=gp_share` triggers the kick (201 body unchanged; source advances) — same flush-and-assert pattern.
- [ ] 4.5 Kick failure path: FakeDrive throwing → submission still 201, error logged, source remains claimable by the next cron/inspect.

## 5. Verification

- [ ] 5.1 `pnpm run check` green (typecheck + lint + full test suite).
- [ ] 5.2 Manual smoke in dev: `pnpm run dev`, submit a Drive folder as a customer → quote appears on the customer dashboard within ~30 s without clicking Inspect (document result; dev cron doesn't run, so this proves the kick).
- [ ] 5.3 `openspec validate auto-inspection --strict` passes.
