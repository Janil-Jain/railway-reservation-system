import type { Migration } from 'kysely/migration';
import * as platformCore from './202612161200_platform_core.js';

/**
 * Every migration, in order. Static imports (instead of scanning the folder) so the same list works
 * under tsx, vitest and the compiled build. Append only; never edit or reorder committed entries.
 */
export const migrations: Record<string, Migration> = {
  '202612161200_platform_core': platformCore,
};
