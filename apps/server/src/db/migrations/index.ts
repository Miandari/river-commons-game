import type { MigrationLists } from '../migrate.js';
import { CORE_MIGRATIONS } from './core.js';
import { DATA_MIGRATIONS } from './data.js';
import { PLAY_MIGRATIONS } from './play.js';
import { ROOMS_MIGRATIONS } from './rooms.js';

/** The research server's migrations: no play table. */
export const MIGRATIONS: MigrationLists = { core: CORE_MIGRATIONS, rooms: ROOMS_MIGRATIONS, data: DATA_MIGRATIONS };

/** The play site's: every research table, and the play tables. */
export const PLAY_SITE_MIGRATIONS: MigrationLists = { ...MIGRATIONS, play: PLAY_MIGRATIONS };
