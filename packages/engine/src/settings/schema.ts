// The condition settings (SPEC 3). Every default here is the brief's default: the 2023 game
// plus the 2024 starvation rule. A condition file lists only what it changes.
import { z } from 'zod';

const number = () => z.number();
const positive = () => z.number().positive();
const atLeastZero = () => z.number().min(0);
const wholeAtLeast = (min: number) => z.number().int().min(min);

const interval = z
  .strictObject({ min: positive().default(1), max: positive().default(2) })
  .prefault({});

const itemSize = (side: number) => z.tuple([positive(), positive()]).default([side, side]);

/**
 * A rule with several modes (growth, onOrange). A condition that changes settings of the default
 * mode need not name the mode: { maxTrash: 3 } means { mode: limit, maxTrash: 3 }. `Bare` is
 * what the default mode's settings look like without `mode`, for the input type.
 */
function withDefaultMode<Rule extends z.ZodType, Bare extends object>(mode: string, rule: Rule) {
  const fill = (value: z.input<Rule> | Bare) =>
    value !== null && typeof value === 'object' && !Array.isArray(value) && !('mode' in value) ? { mode, ...value } : value;
  return z.preprocess(fill, rule).prefault({} as Bare);
}

const growthModes = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('limit'), maxTrash: wholeAtLeast(0).default(5) }),
  z.strictObject({
    mode: z.literal('linear'),
    fullAtTrash: atLeastZero().default(0),
    zeroAtTrash: atLeastZero().default(10),
  }),
  z.strictObject({ mode: z.literal('always') }),
]);
const growth = withDefaultMode<typeof growthModes, { maxTrash?: number }>('limit', growthModes);

const onOrangeModes = z.discriminatedUnion('mode', [
  // The health an orange brings back. Left out, it is maxHealth (filled in with the starvation block).
  z.strictObject({ mode: z.literal('reset'), amount: positive().optional() }),
  z.strictObject({ mode: z.literal('add'), amount: positive().default(10) }),
]);
const onOrange = withDefaultMode<typeof onOrangeModes, { amount?: number }>('reset', onOrangeModes);

/**
 * How a computer player waits when it has nothing to chase (params.wait). `middle`, the default,
 * is river_sim.c's: it heads for the middle line of the orchard or river, and since nobody ever
 * stops by themselves it goes back and forth across it. `edge` parks it against the field's bound
 * across that region, where it stands still (the play site's kinds use it).
 */
export const BOT_WAIT_STYLES = ['middle', 'edge'] as const;
export type BotWaitStyle = (typeof BOT_WAIT_STYLES)[number];

/** A computer player's params: free settings for its policy, and `wait` for every policy. */
export const BotParamsSchema = z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).superRefine((params, ctx) => {
  if (params.wait !== undefined && !(BOT_WAIT_STYLES as readonly unknown[]).includes(params.wait)) {
    ctx.addIssue({ code: 'custom', path: ['wait'], message: `must be ${BOT_WAIT_STYLES.join(' or ')}` });
  }
});

export const BotSeatSchema = z.strictObject({
  seat: wholeAtLeast(1),
  policy: z.string().min(1),
  hungerBelow: positive().optional(),
  params: BotParamsSchema.optional(),
});

const MOVEMENT_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'];

export const SettingsSchema = z
  .strictObject({
    id: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'must be letters, digits, - or _ (it is used as a file name)')
      .default('default'),
    label: z.string().default(''),
    map: z.string().min(1).default('open-field'),
    group: z.strictObject({ size: wholeAtLeast(1).default(4), min: wholeAtLeast(1).default(3) }).prefault({}),
    rounds: z
      .strictObject({
        count: wholeAtLeast(1).default(1),
        durationSeconds: positive().default(300),
        countdownSeconds: atLeastZero().default(5),
        breakSeconds: atLeastZero().default(15),
        carryScores: z.boolean().default(true),
      })
      .prefault({}),
    tickRate: z.number().int().min(10).max(120).multipleOf(10).default(30),
    movement: z.strictObject({ speed: positive().default(8), playersBlock: z.boolean().default(true) }).prefault({}),
    sizes: z
      .strictObject({ playerRadius: positive().default(0.7), orange: itemSize(1.5), trash: itemSize(1) })
      .prefault({}),
    trash: z
      .strictObject({ interval, perSpawn: wholeAtLeast(1).default(1), initial: wholeAtLeast(0).default(0) })
      .prefault({}),
    oranges: z
      .strictObject({ interval, perSpawn: wholeAtLeast(1).default(1), initial: wholeAtLeast(0).default(0), growth })
      .prefault({}),
    spawn: z.strictObject({ avoidOverlap: z.boolean().default(true) }).prefault({}),
    points: z.strictObject({ orange: number().default(1), trash: number().default(0) }).prefault({}),
    starvation: z
      .strictObject({
        enabled: z.boolean().default(true),
        startHealth: positive().default(30),
        maxHealth: positive().default(30),
        lossPerSecond: positive().default(1),
        onOrange,
        whenOut: z.enum(['watch', 'leave']).default('watch'),
        reviveEachRound: z.boolean().default(true),
      })
      .transform(({ onOrange, ...rest }) => ({
        ...rest,
        onOrange: onOrange.mode === 'reset' ? { mode: onOrange.mode, amount: onOrange.amount ?? rest.maxHealth } : onOrange,
      }))
      .prefault({}),
    punishment: z
      .strictObject({
        enabled: z.boolean().default(false),
        who: z.enum(['everyone', 'leader']).default('everyone'),
        leaderSeat: wholeAtLeast(1).default(1),
        key: z
          .string()
          .regex(/^[A-Za-z0-9]+$/, 'must be a key name such as Space, Enter or KeyP')
          .refine((key) => !MOVEMENT_KEYS.includes(key), 'cannot be one of the movement keys (arrows and WASD)')
          .default('Space'),
        range: positive().default(3),
        cost: z.strictObject({ points: atLeastZero().default(0), health: atLeastZero().default(0) }).prefault({}),
        effect: z
          .strictObject({
            points: atLeastZero().default(0),
            health: atLeastZero().default(0),
            freezeSeconds: atLeastZero().default(3),
          })
          .prefault({}),
        cooldownSeconds: atLeastZero().default(5),
        reveal: z.enum(['none', 'target', 'everyone']).default('target'),
      })
      .prefault({}),
    hud: z
      .strictObject({
        timer: z.boolean().default(true),
        ownHealth: z.boolean().default(true),
        othersHealth: z.boolean().default(false),
        scores: z.enum(['all', 'own', 'none']).default('all'),
        cleaned: z.enum(['none', 'own', 'all']).default('none'),
      })
      .prefault({}),
    disconnect: z
      .strictObject({
        avatarWhileAway: z.enum(['stay', 'hide']).default('stay'),
        showToOthers: z.boolean().default(true),
      })
      .prefault({}),
    bots: z
      .strictObject({
        disclose: z.boolean().default(true),
        seats: z.array(BotSeatSchema).default([]),
        // When true, bots in one game never chase the same item (as in river_sim.c).
        coordinate: z.boolean().default(false),
      })
      .prefault({}),
    seed: z.number().int().min(0).nullable().default(null),
  })
  .superRefine((s, ctx) => {
    const problem = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });

    for (const kind of ['trash', 'oranges'] as const) {
      const { min, max } = s[kind].interval;
      if (min > max) problem([kind, 'interval', 'min'], `cannot be more than ${kind}.interval.max (${max})`);
    }
    if (s.group.min > s.group.size) problem(['group', 'min'], `cannot be more than group.size (${s.group.size})`);
    if (s.oranges.growth.mode === 'linear' && s.oranges.growth.zeroAtTrash <= s.oranges.growth.fullAtTrash) {
      problem(['oranges', 'growth', 'zeroAtTrash'], 'must be more than oranges.growth.fullAtTrash');
    }
    const st = s.starvation;
    if (st.startHealth > st.maxHealth) problem(['starvation', 'startHealth'], `cannot be more than starvation.maxHealth (${st.maxHealth})`);
    if (st.onOrange.mode === 'reset' && st.onOrange.amount > st.maxHealth) {
      problem(['starvation', 'onOrange', 'amount'], `cannot be more than starvation.maxHealth (${st.maxHealth})`);
    }
    const p = s.punishment;
    if (p.enabled && p.who === 'leader' && p.leaderSeat > s.group.min) {
      problem(['punishment', 'leaderSeat'], `must be a seat from 1 to group.min (${s.group.min}), so that every game that starts has its leader`);
    }
    if (p.enabled && p.who === 'leader' && s.bots.seats.some((bot) => bot.seat === p.leaderSeat)) {
      problem(['punishment', 'leaderSeat'], `is seat ${p.leaderSeat}, which bots.seats gives to a computer player; the leader must be a person`);
    }
    if (!st.enabled) {
      if (p.cost.health > 0) problem(['punishment', 'cost', 'health'], 'needs starvation.enabled, because health only exists with starvation');
      if (p.effect.health > 0) problem(['punishment', 'effect', 'health'], 'needs starvation.enabled, because health only exists with starvation');
    }
    const seen = new Set<number>();
    s.bots.seats.forEach((bot, i) => {
      if (bot.seat > s.group.size) problem(['bots', 'seats', i, 'seat'], `must be a seat from 1 to group.size (${s.group.size})`);
      if (seen.has(bot.seat)) problem(['bots', 'seats', i, 'seat'], `seat ${bot.seat} is listed twice`);
      seen.add(bot.seat);
      if (bot.hungerBelow === undefined) return;
      if (!st.enabled) problem(['bots', 'seats', i, 'hungerBelow'], 'needs starvation.enabled, because health only exists with starvation');
      else if (!s.hud.ownHealth) {
        problem(['bots', 'seats', i, 'hungerBelow'], 'needs hud.ownHealth, because a computer player sees only what a person in its seat would see');
      }
    });
  });

type Output = z.output<typeof SettingsSchema>;
export type SettingsInput = z.input<typeof SettingsSchema>;
export type BotSeatSettings = z.output<typeof BotSeatSchema>;
export type GrowthRule = Output['oranges']['growth'];
export type MutableSettings = Output;
