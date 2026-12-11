import { addColumnIfMissing, type Migration } from './migrations.js';

/** Schema migrations v19 onwards: portal scan coverage. */
export const PORTAL_MIGRATIONS: readonly Migration[] = [
  {
    version: 19,
    name: 'portal_pages_available',
    up: database => {
      // Listing pages that hold open tenders, when the portal shows it (NULL = unknown). A scan with
      // pages_scanned < pages_available did not read every open tender ("Incomplete scan").
      addColumnIfMissing(database, 'portal_health', 'pages_available', 'INTEGER DEFAULT NULL');
    }
  }
];
