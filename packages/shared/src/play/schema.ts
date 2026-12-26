// The play site's file, config/play/play.yaml (docs/PLAY.md section 3): its name, the line that
// describes it in link previews, the credit and the notice on the first page, its rules, computer
// players, groups, instruction pages, practice round, limits and how long games are kept. Every
// field has a default, so an empty file is the shipped play site.
import { BotParamsSchema, BotSeatSchema, type DeepReadonly } from '@river/engine';
import { z } from 'zod';
import { deepFreeze } from '../merge.js';
import { PAGE_IDS } from '../instructions/types.js';
import { describeIssues } from '../problems.js';

const id = (what: string) => z.string().regex(/^[A-Za-z0-9_]+$/, `must be letters, digits or _ (it names ${what})`);
const conditionFile = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'must be letters, digits, - or _ (it names a file in play/conditions/)');
const words = z.string().min(1);
/** Words on one line (no line breaks), of at most `max` characters. */
const line = (max: number) => words.max(max, `must be at most ${max} characters`).regex(/^[^\n\r]*$/, 'must be one line');
/** A link: its words and a full https:// address (checkPlay checks the address). */
const link = z.strictObject({ text: words, url: z.string() });
/** A limit: a whole number of 1 or more. */
const limit = (fallback: number) => z.number().int().min(1).default(fallback);

/** What the play site is called: the first page's heading, every tab's title, the phone page, link previews. */
export const DEFAULT_NAME = 'Clean Up';

/** One sentence for link previews and search results (play.html's description). */
export const DEFAULT_DESCRIPTION = 'A short game in your browser: eat oranges in an orchard, and take trash out of the river so that they keep growing.';

/** One quiet line on the first page about where the game comes from; `link.text` is a part of `text` that links. */
export const DEFAULT_CREDIT = {
  text: 'Clean Up was first made at DeepMind to study cooperation between AI agents. This version is for people, and its code is open.',
  link: { text: 'its code is open', url: 'https://github.com/Miandari/river-commons-game' },
};

export const DEFAULT_NOTICE = {
  title: 'What is recorded',
  body: [
    'Each game is recorded: every key press and everything that happens on the field, so the game can be played back.',
    'This page keeps a random id in your browser so that you can get back to your game. It does not ask who you are.',
    'A name you type in a group of friends is shown only to the players in that group. It is not saved.',
    'Games are kept for {keepDays} days to check that the site works. They are not used for research.',
  ],
  link: { text: 'About this project', url: 'https://miandari.dev/#clean-up-game' },
};

export const DEFAULT_RULES = [
  { id: 'points', condition: 'play-points', label: 'Points', description: 'Eat oranges to score points. Nobody runs out.' },
  {
    id: 'health',
    condition: 'play-health',
    label: 'With health',
    description: 'Your health falls every second and an orange fills it up again. At 0 you are out for the rest of the game.',
  },
];

/** The play site's computer players park when they have nothing to chase, instead of shaking on the middle line. */
const PARKED = { wait: 'edge' } as const;

export const DEFAULT_KINDS = {
  people_like: {
    label: 'People-like',
    about: 'Goes to the river and leaves it at random, as often as people did in a 2023 study.',
    bot: { policy: 'human_like', params: PARKED },
    hungerBelow: 10,
  },
  eater: { label: 'Eater', about: 'Only eats oranges. It never takes out trash.', bot: { policy: 'greedy', params: PARKED } },
  helper: { label: 'Helper', about: 'Takes out trash whenever there is some, and eats when the river is clean.', bot: { policy: 'cleaner', params: PARKED }, hungerBelow: 15 },
  fixer: {
    label: 'Last-minute fixer',
    about: 'Takes out trash only when one more piece would stop the oranges, and only if nobody else is in the river.',
    bot: { policy: 'step_in_early', params: PARKED },
    hungerBelow: 10,
  },
  late_cleaner: {
    label: 'Late cleaner',
    about: 'Eats until the oranges have stopped growing and are all gone, then takes out trash.',
    bot: { policy: 'wait_for_failure', params: PARKED },
    hungerBelow: 10,
  },
};

export const DEFAULT_PRESETS = [
  { id: 'people_like', label: 'People-like', description: 'They come and go from the river as often as people did in a 2023 study.', seats: ['people_like', 'people_like', 'people_like'] },
  { id: 'eaters', label: 'Only eaters', description: 'They only eat oranges. The oranges soon stop growing unless you take out trash.', seats: ['eater', 'eater', 'eater'] },
  { id: 'helpers', label: 'Helpers', description: 'They take out trash whenever there is some.', seats: ['helper', 'helper', 'helper'] },
  { id: 'fixers', label: 'Last-minute fixers', description: 'They take out trash only just before the oranges would stop growing.', seats: ['fixer', 'fixer', 'fixer'] },
  { id: 'mixed', label: 'Mixed', description: 'A people-like player, an eater and a helper.', seats: ['people_like', 'eater', 'helper'] },
  {
    id: 'surprise',
    label: 'Surprise me',
    description: 'Three computer players picked at random. You find out after the game.',
    surprise: ['people_like', 'eater', 'helper', 'fixer', 'late_cleaner'],
  },
];

export const DEFAULT_PAGES = ['field', 'moving', 'oranges', 'trash', 'growth', 'others', 'health', 'out', 'screen'] as const;

const pageOverride = z.strictObject({ title: z.string().min(1).optional(), body: z.array(z.string().min(1)).min(1).optional() });
const bot = BotSeatSchema.omit({ seat: true });

const KindSchema = z.strictObject({
  /** What the result calls it. */
  label: words,
  /** One sentence the result shows about what it does. */
  about: words,
  /** The engine's computer player (policy and params). hungerBelow goes on the kind. */
  bot: z.strictObject({ policy: z.string().min(1), params: BotParamsSchema.optional() }),
  /** Added only under rules with health: eats whenever its health is under this. */
  hungerBelow: z.number().positive().optional(),
});

const PresetSchema = z.strictObject({
  id: id('the group'),
  label: words,
  description: words,
  /** One kind per seat after the person's, in seat order. */
  seats: z.array(id('a kind')).min(1).optional(),
  /** Each seat gets a kind drawn at random from this list, at each game. */
  surprise: z.array(id('a kind')).min(1).optional(),
});

const RuleSchema = z.strictObject({
  id: id('the rules'),
  /** A file in config/play/conditions/. */
  condition: conditionFile,
  label: words,
  description: words,
});

export const PlaySchema = z
  .strictObject({
    name: line(40).default(DEFAULT_NAME),
    description: line(200).default(DEFAULT_DESCRIPTION),
    credit: z
      .strictObject({ text: line(300), link: link.nullable().default(null) })
      .nullable()
      .default(() => structuredClone(DEFAULT_CREDIT)),
    notice: z
      .strictObject({
        title: words.default(DEFAULT_NOTICE.title),
        body: z.array(words).min(1).default(() => [...DEFAULT_NOTICE.body]),
        link: link.nullable().default(() => ({ ...DEFAULT_NOTICE.link })),
      })
      .prefault({}),
    rules: z.array(RuleSchema).min(1).default(() => structuredClone(DEFAULT_RULES)),
    kinds: z.record(id('a kind'), KindSchema).default(() => structuredClone(DEFAULT_KINDS)),
    solo: z.strictObject({ presets: z.array(PresetSchema).min(1).default(() => structuredClone(DEFAULT_PRESETS)) }).prefault({}),
    friends: z
      .strictObject({
        sizes: z.array(z.number().int()).min(1).default(() => [4, 3, 2]),
        fill: z.array(id('a group')).default(() => ['people_like', 'helpers', 'eaters', 'mixed', 'surprise']),
      })
      .prefault({}),
    instructions: z
      .strictObject({
        pages: z.array(z.enum(PAGE_IDS)).min(1).default(() => [...DEFAULT_PAGES]),
        overrides: z.partialRecord(z.enum(PAGE_IDS), pageOverride).default({}),
      })
      .prefault({}),
    practice: z.strictObject({ durationSeconds: z.number().positive().default(45), bots: z.array(bot).default([]) }).prefault({}),
    device: z.strictObject({ minWidth: z.number().int().min(0).default(900) }).prefault({}),
    audio: z.strictObject({ enabled: z.boolean().default(true) }).prefault({}),
    limits: z
      .strictObject({
        games: limit(10),
        allGames: limit(15),
        lobbies: limit(500),
        loopDelayMs: limit(40),
        minFreeMegabytes: limit(5000),
        perAddress: z
          .strictObject({
            games: limit(3),
            lobbies: limit(8),
            lobbiesPerHour: limit(20),
            startsPerHour: limit(60),
            codeTries: limit(200),
            wrongCodes: limit(10),
            newVisitorsPerHour: limit(100),
          })
          .prefault({}),
        lobbyIdleMinutes: limit(30),
        lobbyHours: limit(3),
      })
      .prefault({}),
    data: z.strictObject({ keepDays: limit(30), keepGames: limit(3000) }).prefault({}),
  })
  .superRefine((play, ctx) => {
    const problem = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const unique = (list: readonly { id: string }[], path: string) =>
      list.forEach((item, i) => {
        if (list.findIndex((other) => other.id === item.id) !== i) problem([path, i, 'id'], `"${item.id}" is used twice; every entry needs its own id`);
      });
    unique(play.rules, 'rules');
    play.solo.presets.forEach((preset, i) => {
      if (play.solo.presets.findIndex((other) => other.id === preset.id) !== i) problem(['solo', 'presets', i, 'id'], `"${preset.id}" is used twice; every group needs its own id`);
    });
    if (play.limits.allGames < play.limits.games) problem(['limits', 'allGames'], `must be at least limits.games (${play.limits.games})`);
  });

export type PlayInput = z.input<typeof PlaySchema>;
export type PlayFile = DeepReadonly<z.output<typeof PlaySchema>>;
export type PlayKind = PlayFile['kinds'][string];
export type PlayPreset = PlayFile['solo']['presets'][number];
export type PlayRule = PlayFile['rules'][number];
export type PlayLimits = PlayFile['limits'];

export type PlayChecked = { ok: true; value: PlayFile } | { ok: false; problems: string[] };

/** Checks the play file's fields and fills in every default. Never throws. Cross-checks with the rules' conditions are checkPlay's. */
export function parsePlayFile(input: unknown): PlayChecked {
  const result = PlaySchema.safeParse(input, { reportInput: true });
  if (!result.success) return { ok: false, problems: describeIssues(result.error.issues, PlaySchema) };
  return { ok: true, value: deepFreeze(result.data) as PlayFile };
}
