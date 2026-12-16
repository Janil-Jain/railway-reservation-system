import type { Migration } from 'kysely/migration';
import * as platformCore from './202612161200_platform_core.js';
import * as identity from './202612161300_identity.js';
import * as catalog from './202612161400_catalog.js';
import * as inventoryAllocations from './202612161500_inventory_allocations.js';
import * as booking from './202612161600_booking.js';
import * as payments from './202612161700_payments.js';
import * as cancellation from './202612161800_cancellation.js';
import * as notifications from './202612161900_notifications.js';

/**
 * Every migration, in order. Static imports (instead of scanning the folder) so the same list works
 * under tsx, vitest and the compiled build. Append only; never edit or reorder committed entries.
 */
export const migrations: Record<string, Migration> = {
  '202612161200_platform_core': platformCore,
  '202612161300_identity': identity,
  '202612161400_catalog': catalog,
  '202612161500_inventory_allocations': inventoryAllocations,
  '202612161600_booking': booking,
  '202612161700_payments': payments,
  '202612161800_cancellation': cancellation,
  '202612161900_notifications': notifications,
};
