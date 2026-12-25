// Imported first by main.tsx, before any module that defines a schema. Zod 4 checks once whether
// it may compile code with Function() (to parse objects faster), and it checks when the first
// object schema is made. The server's Content-Security-Policy forbids that, rightly, so every page
// load reported a blocked eval (a console error in Firefox). Jitless, zod never tries.
import { z } from 'zod';

z.config({ jitless: true });
