import type { MigrationLists } from '../migrate.js';
import { CORE_MIGRATIONS } from './core.js';
import { DATA_MIGRATIONS } from './data.js';
import { ROOMS_MIGRATIONS } from './rooms.js';

export const MIGRATIONS: MigrationLists = { core: CORE_MIGRATIONS, rooms: ROOMS_MIGRATIONS, data: DATA_MIGRATIONS };
