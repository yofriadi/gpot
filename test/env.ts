// Test helpers. `cloudflare:test` still exports the SELF service binding
// (fetcher to the worker's default export) under the workers vitest pool.
import { SELF } from "cloudflare:test";

export { SELF };
