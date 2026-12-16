/**
 * Background worker entrypoint: same codebase as the API, separate process.
 * Will host the hold-expiry sweeper, payment reconciler and outbox relay (milestones M3–M6).
 * Every job must be idempotent and safe to run concurrently with itself.
 */
import { loadConfig } from './platform/config.js';

const config = loadConfig();
console.log(`worker started (env=${config.NODE_ENV}); no jobs registered yet`);
