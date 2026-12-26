// The play site's visitors and lobbies (docs/PLAY.md sections 4 and 5): who is where, the lobbies
// with their codes, the limits, the start of every play game and its result. Plain logic on the
// clock it is given (tick() does the timed work; start() runs it every second): the HTTP routes
// and the lobby room hand it requests and connections, and it starts games through the same
// launcher and game room as the research queue.
import { randomBytes, randomInt } from 'node:crypto';
import type { BotConfig } from '@river/engine';
import {
  BUSY_WORDS,
  deviceProblems,
  listAnd,
  lobbyClosedMessage,
  nameClash,
  normalizeCode,
  normalizeName,
  parseLobbyMessage,
  PLAY_CLOSED_WORDS,
  PLAY_STUDY_ID,
  publicPlayConfig,
  removedMessage,
  START_REFUSED_ADDRESS,
  START_REFUSED_WORDS,
  TOO_MANY_TRIES,
  CODE_ALPHABET,
  CODE_LENGTH,
  type DeviceInfo,
  type GameTicket,
  type JoinRequest,
  type LobbyClientMessage,
  type LobbyClosedWhy,
  type LobbyOptions,
  type LobbyPlace,
  type LobbyServerMessage,
  type LobbyServerMessages,
  type LobbyView,
  type PausedWhy,
  type PlayAnswer,
  type PlayBusyWhy,
  type PlayFile,
  type PlayGamePlayer,
  type PlayMode,
  type PlayPlace,
  type PlayPreset,
  type PlayResult,
  type PlayRule,
  type PublicPlayConfig,
  type RemovedWhy,
  type SoloRequest,
  type StartRefusedWhy,
  type VisitRequest,
  type VisitResponse,
} from '@river/shared';
import type { LoadedCondition } from '@river/engine/node';
import type { ServerDeps } from '../deps.js';
import { addressKey } from '../http/address.js';
import type { GameLauncher } from '../rooms/game/launcher.js';
import type { GameRegistry } from '../rooms/game/registry.js';
import { lettersBySeat, seatSpecs, type GamePlan } from '../rooms/plan.js';
import { fail, NO_TAB_MESSAGE, SessionError } from '../sessions/errors.js';
import { hashToken, newToken } from '../sessions/tokens.js';
import type { GuardReadings } from './guards.js';
import { AddressLimits } from './limits.js';
import { playResult } from './results.js';
import { utcDay, type EndedEarly, type PlayTables } from './tables.js';

/** The play site's timing (docs/PLAY.md section 5, "Lobby timing"). Tests may shorten it. */
export const PLAY_TIMING = {
  /** How often tick() runs when started. */
  tickMs: 1000,
  /** A `beat` to each lobby member this often. */
  beatMs: 2000,
  /** Games nobody plays are looked for this often. */
  presenceMs: 5000,
  /** A member with no lobby connection, and not in the running game, leaves the lobby after this. */
  awayRemoveMs: 120_000,
  /** A member away longer than this at Start is not seated. */
  seatAwayMs: 15_000,
  /**
   * A play game in which no person has pressed a key for this long (from its start) stops as
   * abandoned; an open connection alone is not playing. A connected person out of health counts
   * as playing: they are watching, with nothing to press for.
   */
  abandonMs: 60_000,
  /** A play game counts toward limits.games while a person plays in it (connected, with a key press within abandonMs), and this long after. */
  countsAfterMs: 20_000,
  /** A new play game counts toward limits.games for this long before anyone has played in it. */
  launchCountsMs: 10_000,
  /** A friends' lobby nobody has joined the lobby room of closes after this, and never counted toward the lobby limits. */
  unattachedMs: 25_000,
  /** A solo lobby with no game is forgotten after this. */
  soloForgetMs: 30 * 60_000,
  /** A closed lobby's code is not given out again for this long, if anyone joined it. */
  codeRetiredMs: 24 * 3_600_000,
  /** Lobbies made and closed are logged as one count this often. */
  lobbyLogMs: 60_000,
  /** play_visitors.seen_at is written at most this often per visitor. */
  seenEveryMs: 10 * 60_000,
  /** A visitor at home with nothing to show is forgotten from memory after this (the database keeps it). */
  visitorForgetMs: 60 * 60_000,
};
export type PlayTiming = typeof PLAY_TIMING;

export const PLAY_NO_VISITOR = 'This page lost track of your game. Please reload the page.';
export const PLAY_TAKEN_OVER = 'The game is open in another tab or window. Please go on there.';
const UNKNOWN_CHOICE = 'The page asked for a game the site does not offer. Please reload the page.';
const FAILED_START = 'The game could not start. Please try again.';
/** The label of a computer place whose kind is drawn at Start (a surprise group). */
export const SURPRISE_PLACE = 'Picked at random';
/** At most this many tabs' devices are remembered between a visit and the first action. */
const TAB_DEVICES = 20_000;
/** The games this process started that it remembers, so it never rebuilds their results (the oldest go first). */
const OWN_GAMES = 100_000;
/** At most this many retired codes are kept (the oldest go first): out of 2.6 billion, a repeat is rare and harmless. */
export const RETIRED_CODES_MAX = 200_000;
/** Seconds a refused browser is asked to wait before trying again (Retry-After). */
export const BUSY_RETRY_SECONDS = 60;

/** What a request says about who sent it. */
export interface PlayRequest {
  /** The visitor token (bearer), or null. */
  token: string | null;
  /** The tab id (TAB_HEADER). */
  tab: string | null;
  /** The address the server sees (req.ip); counted in memory only. */
  address: string;
  /** The game token the browser holds (GAME_TOKEN_HEADER). */
  gameToken?: string | null;
}

/** A lobby connection, as the lobby room hands it over. */
export interface LobbyLink {
  readonly tab: string;
  send<K extends LobbyServerMessage>(type: K, payload: LobbyServerMessages[K]): void;
  /** Closes the connection (code 4000); with a notice, the browser is told first not to join again. */
  close(notice?: { kind: 'taken_over' }): void;
}

/** Who a lobby connection belongs to: set at the room's onAuth, from the visitor token only. */
export interface LobbyAuth {
  visitorId: string;
}

export interface PlayServiceOptions {
  deps: ServerDeps;
  play: PlayFile;
  /** The rules' conditions, by id. */
  conditions: ReadonlyMap<string, LoadedCondition>;
  launcher: Pick<GameLauncher, 'launch'>;
  games: Pick<GameRegistry, 'byRoomId'>;
  tables: PlayTables;
  readings: GuardReadings;
  /** A whole number from 0 to below `max` (surprise draws, codes); crypto's randomInt by default. */
  pick?: (max: number) => number;
  timing?: Partial<PlayTiming>;
  /** At most this many retired codes are kept; RETIRED_CODES_MAX by default. */
  retiredCodesMax?: number;
}

interface Member {
  visitor: Visitor;
  name: string | null;
  link: LobbyLink | null;
  /** Server clock since the member has had no lobby connection; null while connected. */
  awaySince: number | null;
  ready: boolean;
  joinedAt: number;
}

interface SeatOf {
  seat: number;
  sessionId: string;
  /** The play session token issued at Start. */
  token: string;
  /** Said when the person plays under another letter than their lobby place's ("You play as B this game."). */
  seatNote?: string;
}

interface LobbyGame {
  gameId: string;
  roomId: string;
  rules: string;
  mode: PlayMode;
  players: PlayGamePlayer[];
  /** People by visitor id. */
  seats: Map<string, SeatOf>;
  /** Computer players' kinds, by seat. */
  kinds: Map<number, string>;
  /** The starter's address key (limits.perAddress.games). */
  address: string;
  startedAt: number;
  /** A person's last key press (or a check that found a connected person out of health); null before any. */
  pressedAt: number | null;
  /** The last check that found a person playing: connected, with a key press within abandonMs, or out of health. */
  playingAt: number | null;
  endedEarly: EndedEarly | null;
  /** The settle has been handled. */
  over: boolean;
  lobby: Lobby;
}

interface Lobby {
  id: string;
  mode: PlayMode;
  /** Friends only. */
  code: string | null;
  /** Solo: size is every seat, fill is the preset. */
  options: LobbyOptions;
  members: Member[];
  creator: Visitor | null;
  /** Visitors who may not join again, by removal id. */
  removed: Map<string, { visitor: string; label: string }>;
  state: 'open' | 'starting' | 'playing';
  game: LobbyGame | null;
  last: { result: PlayResult; seats: Map<string, number> } | null;
  madeAt: number;
  /** The last Start or the last game's end, whichever is later. */
  activeAt: number;
  /** The address key that made it (limits.perAddress.lobbies). */
  madeBy: string;
  /** The lobby a visitor left to join this one, by visitor id. */
  leftOther: Map<string, string>;
  /** Someone joined its lobby room: from then on it counts toward limits.lobbies and perAddress.lobbies. */
  counted: boolean;
  /** Someone besides its maker joined it, so its code was given out: retired when it closes. */
  shared: boolean;
  closed: boolean;
}

interface HomeNotes {
  left?: { code: string };
  closed?: { code: string; why: LobbyClosedWhy };
  removed?: { code: string; why: RemovedWhy };
  lastResult?: PlayResult;
}

interface Visitor {
  id: string;
  tokenHash: string;
  /** The tab that holds the visitor now; null when known only from the database. */
  tab: string | null;
  lobby: Lobby | null;
  /** The running game the visitor plays in. */
  game: { game: LobbyGame; seat: SeatOf } | null;
  home: HomeNotes;
  /** A solo game is being started for this visitor. */
  starting: boolean;
  seenWrittenAt: number;
  activeAt: number;
}

interface Person {
  tab: string;
  name: string | null;
  seat: number;
}

/** Why a lobby closed, as the log counts it: the reasons members hear, and a lobby nobody ever joined the room of. */
type LobbyEnd = LobbyClosedWhy | 'unattached';

export class PlayService {
  /** The browser's copy of the play file (in every visit). */
  readonly config: PublicPlayConfig;
  /** The play file the site runs with. */
  readonly file: PlayFile;
  private readonly deps: ServerDeps;
  private readonly play: PlayFile;
  private readonly timing: PlayTiming;
  private readonly limits: AddressLimits;
  private readonly pick: (max: number) => number;
  private readonly visitors = new Map<string, Visitor>();
  private readonly byHash = new Map<string, string>();
  private readonly lobbies = new Map<string, Lobby>();
  private readonly codes = new Map<string, Lobby>();
  private readonly retiredCodes = new Map<string, number>();
  private readonly running = new Set<LobbyGame>();
  private readonly tabDevices = new Map<string, DeviceInfo>();
  private readonly settling = new Set<Promise<void>>();
  /** Games this process started: their results come from memory, never rebuilt. */
  private readonly ownGames = new Set<string>();
  private busyToday = { day: '', site: 0, address: 0, lobbies: 0 };
  /** Lobbies made and closed since the last count was logged. */
  private lobbyLog: { made: number; closed: Map<LobbyEnd, number>; since: number };
  private accepting = true;
  private timer: NodeJS.Timeout | null = null;
  private lastBeat = -Infinity;
  private lastPresence = -Infinity;

  constructor(private readonly options: PlayServiceOptions) {
    this.deps = options.deps;
    this.play = options.play;
    this.file = options.play;
    this.timing = { ...PLAY_TIMING, ...options.timing };
    this.pick = options.pick ?? ((max) => randomInt(max));
    this.limits = new AddressLimits(this.play.limits.perAddress, () =>
      this.deps.log.warn('More than 100 wrong game codes came in a minute: joins by code from the addresses that sent wrong ones are refused for a minute'),
    );
    this.config = publicPlayConfig(this.play, options.conditions);
    this.lobbyLog = { made: 0, closed: new Map(), since: this.deps.now() };
  }

  // ---------------------------------------------------------------- life cycle

  start(): void {
    if (this.timer) return;
    this.options.readings.start();
    this.timer = setInterval(() => this.tick(), this.timing.tickMs).unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.options.readings.stop();
    this.logLobbies(this.deps.now(), true);
  }

  /**
   * At shutdown: new games, lobbies and joins are refused (play_closed, restarting), lobbies with
   * no running game close at once, and the others close once their game's result is sent.
   */
  stopAccepting(): void {
    if (!this.accepting) return;
    this.accepting = false;
    for (const lobby of [...this.lobbies.values()]) if (lobby.mode === 'friends' && !lobby.game) this.closeLobby(lobby, 'restarting');
  }

  get isAccepting(): boolean {
    return this.accepting;
  }

  /** Resolves once every game that has settled has its result handled. */
  async idle(): Promise<void> {
    while (this.settling.size) await Promise.allSettled([...this.settling]);
  }

  /** The timed work: beats, members away too long, idle and old lobbies, games nobody plays. Never throws. */
  tick(now = this.deps.now()): void {
    this.guard('Sending lobby beats', () => {
      if (now - this.lastBeat < this.timing.beatMs) return;
      this.lastBeat = now;
      for (const lobby of this.lobbies.values()) for (const m of lobby.members) m.link?.send('beat', {});
    });
    this.guard('Checking the lobbies', () => this.sweepLobbies(now));
    this.guard('Looking for games nobody plays', () => {
      if (now - this.lastPresence < this.timing.presenceMs) return;
      this.lastPresence = now;
      this.abandonGames(now);
    });
    this.guard('Forgetting old codes and visitors', () => this.forget(now));
    this.guard('Counting lobbies in the log', () => this.logLobbies(now));
  }

  // ---------------------------------------------------------------- HTTP

  /** POST /api/play/visit: the config, where the visitor is, what the device lacks, and whether play is closed. Never makes a visitor. */
  visit(request: PlayRequest, body: VisitRequest): VisitResponse {
    this.rememberDevice(body.tab, body.device);
    const problems = deviceProblems(this.config.device, body.device);
    const playClosed = this.closedWhy();
    const visitor = request.token ? this.visitorFor(request.token) : undefined;
    if (!visitor) return { token: null, config: this.config, place: { at: 'home' }, deviceProblems: problems, playClosed };
    this.touch(visitor);
    let place: PlayPlace;
    const open = visitor.tab === null || visitor.tab === body.tab ? null : this.openConnection(visitor);
    if (visitor.tab === null || visitor.tab === body.tab) {
      visitor.tab = body.tab;
      place = this.placeOf(visitor, request.gameToken ?? null);
    } else if (problems.some((p) => !p.canFix) && (visitor.lobby || visitor.game)) {
      // A phone never takes a lobby or a game from the computer that holds it.
      place = this.placeOf(visitor, null);
    } else if (open && !body.takeOver) {
      place = { at: 'other_tab', has: open };
    } else {
      this.moveTo(visitor, body.tab);
      place = this.placeOf(visitor, request.gameToken ?? null);
    }
    return { token: request.token, config: this.config, place, deviceProblems: problems, playClosed };
  }

  /** GET /api/play/place. */
  place(request: PlayRequest): PlayAnswer {
    const visitor = this.actor(request, true)!;
    return this.answer(request, visitor);
  }

  /** POST /api/play/solo: a game with computer players, started at once. */
  async solo(request: PlayRequest, body: SoloRequest): Promise<PlayAnswer> {
    const rule = this.rule(body.rules);
    const preset = this.play.solo.presets.find((p) => p.id === body.preset);
    if (!rule || !preset) throw fail('invalid', { message: UNKNOWN_CHOICE });
    const visitor = this.actor(request, false);
    return this.startSolo(request, visitor, rule, preset);
  }

  /** POST /api/play/again: solo, a new game with the same group and rules; friends, back to the lobby and ready. */
  async again(request: PlayRequest): Promise<PlayAnswer> {
    const visitor = this.actor(request, true)!;
    const lobby = visitor.lobby;
    if (lobby?.mode === 'friends') {
      const member = lobby.members.find((m) => m.visitor === visitor);
      if (member && lobby.creator !== visitor && !member.ready) {
        member.ready = true;
        this.broadcast(lobby);
      }
      return this.answer(request, visitor);
    }
    if (lobby?.mode === 'solo' && !lobby.game) {
      const rule = this.rule(lobby.options.rules);
      const preset = this.play.solo.presets.find((p) => p.id === lobby.options.fill);
      if (rule && preset) return this.startSolo(request, visitor, rule, preset);
    }
    return this.answer(request, visitor);
  }

  /** POST /api/play/lobbies: make a friends' game. */
  createLobby(request: PlayRequest, options: LobbyOptions): PlayAnswer {
    this.checkOptions(options);
    let visitor = this.actor(request, false);
    this.refuseDevice(request.tab!);
    this.refuseClosed();
    if (visitor?.game) throw fail('in_game');
    const now = this.deps.now();
    const key = addressKey(request.address);
    // Only lobbies someone has joined the room of count: one made over plain HTTP holds nothing.
    const open = this.countedLobbies();
    if (open.length >= this.play.limits.lobbies) throw this.busy('lobbies');
    if (open.filter((l) => l.madeBy === key).length >= this.play.limits.perAddress.lobbies) throw this.busy('address');
    if (!this.limits.mayMakeLobby(request.address, now)) throw this.busy('address');
    if (!visitor && !this.limits.mayMakeVisitor(request.address, now)) throw this.busy('address');
    visitor ??= this.makeVisitor(request, now);
    this.leaveLobby(visitor, 'switched');
    const lobby = this.newLobby('friends', { ...options }, key, now, this.newCode());
    this.limits.madeLobby(request.address, now);
    this.lobbyLog.made += 1;
    this.addMember(lobby, visitor, null, now);
    lobby.creator = visitor;
    return this.answer(request, visitor);
  }

  /** POST /api/play/join: join a friends' game by its code (or a whole invite link). */
  join(request: PlayRequest, body: JoinRequest): PlayAnswer {
    let visitor = this.actor(request, false);
    const now = this.deps.now();
    const refusal = this.limits.tryCode(request.address, visitor?.id ?? null, now);
    if (refusal) throw fail('too_many_requests', { message: TOO_MANY_TRIES });
    const code = normalizeCode(body.code);
    if (!code) {
      this.limits.badCode(request.address, now);
      throw fail('bad_code');
    }
    this.refuseClosed();
    this.refuseDevice(request.tab!);
    const lobby = this.codes.get(code);
    if (!lobby || lobby.closed) {
      this.limits.wrongCode(request.address, visitor?.id ?? null, now);
      throw fail('no_lobby');
    }
    if (visitor && lobby.members.some((m) => m.visitor === visitor)) return this.answer(request, visitor);
    if (visitor && [...lobby.removed.values()].some((r) => r.visitor === visitor!.id)) throw fail('removed');
    if (visitor?.game) throw fail('in_game');
    if (lobby.members.length >= lobby.options.size) throw fail('lobby_full');
    if (!visitor && !this.limits.mayMakeVisitor(request.address, now)) throw this.busy('address');
    visitor ??= this.makeVisitor(request, now);
    const previous = visitor.lobby;
    this.leaveLobby(visitor, 'switched');
    if (previous?.mode === 'friends' && previous.code && !previous.closed) lobby.leftOther.set(visitor.id, previous.code);
    // A name that fails the rule, or looks like another member's or a label of the page, is left out.
    const name = body.name === undefined ? null : normalizeName(body.name);
    const named = name?.ok && name.name !== null && !nameClash(name.name, lobby.members.map((m) => m.name)) ? name.name : null;
    lobby.shared = true;
    this.addMember(lobby, visitor, named, now);
    return this.answer(request, visitor);
  }

  /** POST /api/play/leave: out of the solo or friends' lobby. A seat in a running game stays until it ends. */
  leave(request: PlayRequest): PlayAnswer {
    const visitor = this.actor(request, true)!;
    if (visitor.lobby?.mode === 'solo' && visitor.game) this.leaveGameOf(visitor);
    this.leaveLobby(visitor, 'left');
    return this.answer(request, visitor);
  }

  /** POST /api/play/leave-game: solo, the game stops now and its result is the place; friends, back to the lobby. */
  leaveGame(request: PlayRequest): PlayAnswer {
    const visitor = this.actor(request, true)!;
    this.leaveGameOf(visitor);
    return this.answer(request, visitor);
  }

  // ---------------------------------------------------------------- the lobby room

  /** The lobby room's onAuth: the visitor must be in a friends' lobby, in this tab. */
  forLobby(token: string | null, tab: string | null): LobbyAuth {
    const visitor = token ? this.visitorFor(token) : undefined;
    if (!visitor) throw fail('no_session', { message: PLAY_NO_VISITOR });
    if (!tab) throw fail('invalid', { message: NO_TAB_MESSAGE });
    if (visitor.tab !== tab) throw fail('taken_over', { message: PLAY_TAKEN_OVER });
    if (visitor.lobby?.mode !== 'friends') throw fail('no_lobby');
    return { visitorId: visitor.id };
  }

  /** On a reconnection: the visitor is still in a friends' lobby, in this tab. Throws as forLobby does. */
  recheck(auth: LobbyAuth, tab: string): void {
    const visitor = this.visitors.get(auth.visitorId);
    if (!visitor) throw fail('no_session', { message: PLAY_NO_VISITOR });
    if (visitor.tab !== tab) throw fail('taken_over', { message: PLAY_TAKEN_OVER });
    if (visitor.lobby?.mode !== 'friends') throw fail('no_lobby');
  }

  /** A lobby connection joined or came back: it gets the view, and `started` while its member is seated in the running game. */
  attach(auth: LobbyAuth, link: LobbyLink): void {
    const visitor = this.visitors.get(auth.visitorId);
    const lobby = visitor?.lobby;
    const member = lobby?.members.find((m) => m.visitor === visitor);
    if (!visitor || !lobby || !member || visitor.tab !== link.tab) return link.close();
    if (member.link && member.link !== link) member.link.close({ kind: 'taken_over' });
    member.link = link;
    member.awaySince = null;
    lobby.counted = true;
    this.touch(visitor);
    link.send('lobby', this.viewFor(lobby, member));
    if (visitor.game && visitor.game.game === lobby.game) link.send('started', this.started(visitor.game.game, visitor.game.seat));
    this.broadcast(lobby, member);
  }

  /** A lobby connection dropped (it may come back) or closed. */
  detach(auth: LobbyAuth, link: LobbyLink): void {
    const visitor = this.visitors.get(auth.visitorId);
    const lobby = visitor?.lobby;
    const member = lobby?.members.find((m) => m.visitor === visitor && m.link === link);
    if (!lobby || !member) return;
    member.link = null;
    member.awaySince = this.deps.now();
    this.broadcast(lobby);
  }

  /** A message from a lobby connection; anything malformed or not allowed is dropped. */
  message(auth: LobbyAuth, link: LobbyLink, type: LobbyClientMessage, payload: unknown): void {
    const visitor = this.visitors.get(auth.visitorId);
    const lobby = visitor?.lobby;
    const member = lobby?.members.find((m) => m.visitor === visitor && m.link === link);
    if (!visitor || !lobby || !member) return;
    this.touch(visitor);
    const creator = lobby.creator === visitor;
    switch (type) {
      case 'name': {
        const message = parseLobbyMessage('name', payload);
        const name = message && normalizeName(message.name);
        if (!name?.ok || name.name === member.name) return;
        if (name.name !== null && nameClash(name.name, lobby.members.filter((m) => m !== member).map((m) => m.name))) return;
        member.name = name.name;
        return this.broadcast(lobby);
      }
      case 'ready': {
        const message = parseLobbyMessage('ready', payload);
        if (!message || creator || member.ready === message.ready) return;
        member.ready = message.ready;
        return this.broadcast(lobby);
      }
      case 'options': {
        const message = parseLobbyMessage('options', payload);
        if (!message || !creator || lobby.game || lobby.state !== 'open' || !this.optionsFit(message) || message.size < lobby.members.length) return;
        lobby.options = { ...message };
        return this.broadcast(lobby);
      }
      case 'start':
        // An error here must never become an unhandled rejection, which stops the server.
        if (parseLobbyMessage('start', payload) && creator) this.startFriends(lobby).catch((error: unknown) => this.deps.log.error(`Play: starting the game of lobby ${lobby.id} failed`, error));
        return;
      case 'remove': {
        const message = parseLobbyMessage('remove', payload);
        if (!message || !creator) return;
        const target = this.ordered(lobby)[message.seat - 1];
        if (!target || target === member || (target.visitor.game && target.visitor.game.game === lobby.game)) return;
        return this.removeMember(lobby, target, 'by_creator');
      }
      case 'allow': {
        const message = parseLobbyMessage('allow', payload);
        if (!message || !creator || !lobby.removed.delete(message.id)) return;
        return this.broadcast(lobby);
      }
    }
  }

  // ---------------------------------------------------------------- the admin pages

  /** What the play site's admin card shows from memory. */
  facts(now = this.deps.now()) {
    this.countDay(now);
    return {
      accepting: this.accepting,
      running: { withPeople: this.gamesWithPeople(now), all: this.running.size },
      lobbies: this.countedLobbies().length,
      refusing: this.siteRefusal(now),
      loopDelayMs: this.options.readings.loopDelayMs(),
      freeMegabytes: this.options.readings.freeMegabytes(),
      busyToday: { site: this.busyToday.site, address: this.busyToday.address, lobbies: this.busyToday.lobbies },
    };
  }

  // ---------------------------------------------------------------- starting games

  private async startSolo(request: PlayRequest, visitor: Visitor | null, rule: PlayRule, preset: PlayPreset): Promise<PlayAnswer> {
    this.refuseDevice(request.tab!);
    this.refuseClosed();
    if (visitor?.game || visitor?.starting) throw fail('in_game');
    const now = this.deps.now();
    if (!visitor && !this.limits.mayMakeVisitor(request.address, now)) throw this.busy('address');
    const refusal = this.newGameRefusal(request.address, now);
    if (refusal) throw this.busy(refusal);
    if (visitor) visitor.starting = true;
    const key = addressKey(request.address);
    const lobby = this.newLobby('solo', { size: this.condition(rule).settings.group.size, rules: rule.id, fill: preset.id }, key, now, null);
    let started: { game: LobbyGame; seats: SeatOf[] };
    try {
      started = await this.launch(lobby, [{ tab: request.tab!, name: null, seat: 1 }], key);
    } catch (error) {
      this.lobbies.delete(lobby.id);
      throw error instanceof SessionError ? error : this.failedStart(error);
    } finally {
      if (visitor) visitor.starting = false;
    }
    const player = visitor ?? this.makeVisitor(request, now);
    this.leaveLobby(player, 'switched');
    this.addMember(lobby, player, null, now);
    lobby.creator = player;
    this.seatVisitor(started.game, player, started.seats[0]!);
    this.recordGame(started.game, lobby);
    return this.answer(request, player);
  }

  /** The creator pressed Start: seats the creator and the members who are ready and here; fills the rest if asked. */
  private async startFriends(lobby: Lobby): Promise<void> {
    const refuse = (why: StartRefusedWhy, message = START_REFUSED_WORDS[why]) => {
      for (const m of lobby.members) m.link?.send('start_refused', { why, message });
    };
    if (!this.accepting) return refuse('restarting');
    if (lobby.state !== 'open' || lobby.game) return;
    if (this.deps.sessions.isPaused(PLAY_STUDY_ID)) return refuse('closed');
    const now = this.deps.now();
    const seated = this.toSeat(lobby, now);
    if (seated.length < 2 && lobby.options.fill === null) return refuse('too_few');
    // Counted by the address that made the lobby: Start comes over the lobby's connection.
    const refusal = this.newGameRefusal(lobby.madeBy, now);
    if (refusal) return refuse('busy', refusal === 'address' ? START_REFUSED_ADDRESS : START_REFUSED_WORDS.busy);
    lobby.state = 'starting';
    this.broadcast(lobby);
    // With computer players in the empty places, everyone keeps their lobby place (letter and
    // colour), and the places of members left out get computer players too. Without, the people
    // take seats 1, 2, 3..., and someone whose letter changes is told.
    const ordered = this.ordered(lobby);
    const seatOf = (m: Member, i: number) => (lobby.options.fill === null ? i + 1 : ordered.indexOf(m) + 1);
    let started: { game: LobbyGame; seats: SeatOf[] };
    try {
      started = await this.launch(lobby, seated.map((m, i) => ({ tab: m.visitor.tab ?? m.link?.tab ?? 'unknown', name: m.name, seat: seatOf(m, i) })), lobby.madeBy);
    } catch (error) {
      this.deps.log.error(`Play: the game of lobby ${lobby.id} could not start`, error);
      lobby.state = 'open';
      if (!lobby.closed) {
        refuse('failed');
        this.broadcast(lobby);
      }
      return;
    }
    const { game } = started;
    seated.forEach((member, i) => {
      const seat = started.seats[i]!;
      const letter = game.players.find((p) => p.seat === seat.seat)!.letter;
      if (letter !== letterAt(ordered.indexOf(member) + 1)) seat.seatNote = `You play as ${letter} this game.`;
      this.seatVisitor(game, member.visitor, seat);
      member.link?.send('started', this.started(game, seat));
    });
    for (const member of lobby.members) member.ready = false;
    this.recordGame(game, lobby);
    if (!lobby.closed) this.broadcast(lobby);
  }

  /** Who Start seats: the creator, then the members who are ready and here (or away 15 seconds or less), in lobby order. */
  private toSeat(lobby: Lobby, now: number): Member[] {
    const present = (m: Member) => m.awaySince === null || now - m.awaySince <= this.timing.seatAwayMs;
    return this.ordered(lobby).filter((m, i) => i === 0 || (m.ready && present(m)));
  }

  /**
   * Makes the sessions and the plan for a game and launches it: the people on their seats, then
   * (solo, or friends with fill) computer players in the other seats up to the lobby's size, in
   * seat order. A launch that fails releases the sessions.
   */
  private async launch(lobby: Lobby, people: Person[], address: string): Promise<{ game: LobbyGame; seats: SeatOf[] }> {
    const rule = this.rule(lobby.options.rules)!;
    const condition = this.condition(rule);
    const health = condition.settings.starvation.enabled;
    const kinds = this.kindsFor(lobby, people.length);
    // The kinds go to the places after the members first, as the lobby view shows them, then to
    // the places of members left out.
    const taken = new Set(people.map((p) => p.seat));
    const free = Array.from({ length: people.length + kinds.length }, (_, i) => i + 1).filter((seat) => !taken.has(seat));
    const members = lobby.members.length;
    const order = [...free.filter((seat) => seat > members), ...free.filter((seat) => seat <= members)];
    const computers = kinds.map((kind, i) => ({ seat: order[i]!, kind }));
    const sessions = people.map((p) => ({ person: p, ...this.deps.sessions.startUnlinked(PLAY_STUDY_ID, rule.condition, { tab: p.tab, device: this.deviceOf(p.tab) }) }));
    const plan: GamePlan = {
      studyId: PLAY_STUDY_ID,
      conditionId: rule.condition,
      people: sessions.map((s) => ({ sessionId: s.sessionId, seat: s.person.seat })),
      bots: computers.map((c) => ({ seat: c.seat, bot: this.botOf(c.kind, health) })).sort((a, b) => a.seat - b.seat),
    };
    let tickets: ReadonlyMap<string, GameTicket>;
    try {
      tickets = await this.options.launcher.launch(plan);
    } catch (error) {
      for (const s of sessions) {
        try {
          this.deps.sessions.endInQueue(s.sessionId, 'released');
        } catch (release) {
          this.deps.log.error(`Play: releasing session ${s.sessionId} after a failed launch failed`, release);
        }
      }
      throw error;
    }
    const first = tickets.values().next().value!;
    const now = this.deps.now();
    const letters = lettersBySeat(seatSpecs(plan));
    const game: LobbyGame = {
      gameId: first.gameId,
      roomId: first.roomId,
      rules: rule.id,
      mode: lobby.mode,
      players: [
        ...sessions.map((s) => ({ seat: s.person.seat, letter: letters.get(s.person.seat)!, name: s.person.name, computer: false })),
        ...computers.map((c) => ({ seat: c.seat, letter: letters.get(c.seat)!, name: null, computer: true })),
      ].sort((a, b) => a.seat - b.seat),
      seats: new Map(),
      kinds: new Map(computers.map((c) => [c.seat, c.kind])),
      address,
      startedAt: now,
      pressedAt: null,
      playingAt: null,
      endedEarly: null,
      over: false,
      lobby,
    };
    lobby.game = game;
    this.ownGames.add(game.gameId);
    if (this.ownGames.size > OWN_GAMES) this.ownGames.delete(this.ownGames.values().next().value!);
    lobby.state = 'playing';
    lobby.activeAt = now;
    this.running.add(game);
    this.limits.started(address, now);
    const running = this.options.games.byRoomId(game.roomId);
    const settled = running ? running.settled : Promise.resolve();
    const handled = settled.then(() => this.guard(`Making the result of game ${game.gameId}`, () => this.settle(game)));
    this.settling.add(handled);
    void handled.finally(() => this.settling.delete(handled));
    this.deps.log.info(`Play: game ${game.gameId} started (${lobby.mode}, ${rule.id}, ${people.length} people, ${kinds.length} computer players)`);
    return { game, seats: sessions.map((s) => ({ seat: s.person.seat, sessionId: s.sessionId, token: s.token })) };
  }

  /** The kinds of the computer places after `people` people: a group's kinds in order, or drawn at random from a surprise group. */
  private kindsFor(lobby: Lobby, people: number): string[] {
    const empty = lobby.options.size - people;
    const preset = lobby.options.fill === null ? null : this.play.solo.presets.find((p) => p.id === lobby.options.fill);
    if (!preset || empty <= 0) return [];
    if (preset.seats) return preset.seats.slice(0, empty);
    const from = preset.surprise ?? [];
    return Array.from({ length: empty }, () => from[this.pick(from.length)]!);
  }

  private botOf(kind: string, health: boolean): BotConfig {
    const k = this.play.kinds[kind]!;
    const bot: BotConfig = { policy: k.bot.policy, ...(k.bot.params ? { params: { ...k.bot.params } } : {}) };
    if (health && k.hungerBelow !== undefined) bot.hungerBelow = k.hungerBelow;
    return bot;
  }

  /** The visitor now plays in the game (a solo game's visitor may be made only once its game is running). */
  private seatVisitor(game: LobbyGame, visitor: Visitor, seat: SeatOf): void {
    game.seats.set(visitor.id, seat);
    if (visitor.tab) this.deps.sessions.moveTab(seat.sessionId, visitor.tab);
    visitor.game = { game, seat };
    visitor.home = {};
  }

  /** play_games and play_seats, right after the launch. A failure is logged: the game runs on, shown as "mode unknown". */
  private recordGame(game: LobbyGame, lobby: Lobby): void {
    this.guard(`Saving what play game ${game.gameId} is`, () => {
      const seats = [
        ...[...game.seats].map(([visitorId, s]) => ({ seat: s.seat, visitorId, kind: null })),
        ...[...game.kinds].map(([seat, kind]) => ({ seat, visitorId: null, kind })),
      ];
      this.options.tables.addGame(
        {
          gameId: game.gameId,
          mode: lobby.mode,
          rules: game.rules,
          preset: lobby.mode === 'solo' ? lobby.options.fill : null,
          fill: lobby.mode === 'friends' ? lobby.options.fill : null,
          lobbyId: lobby.id,
          people: game.seats.size,
          computers: game.kinds.size,
        },
        seats,
      );
    });
  }

  /** The game is over (ended, interrupted or abandoned): its result goes to the lobby, and the lobby is open again. */
  private settle(game: LobbyGame): void {
    if (game.over) return;
    game.over = true;
    this.running.delete(game);
    const { lobby } = game;
    const names = new Map(game.players.map((p) => [p.seat, p.name]));
    const result = playResult({ db: this.deps.db, tables: this.options.tables, play: this.play, gameId: game.gameId, names });
    const meta = this.options.tables.game(game.gameId);
    if (meta) this.options.tables.countDay(this.deps.now(), meta);
    for (const visitorId of game.seats.keys()) {
      const visitor = this.visitors.get(visitorId);
      if (visitor?.game?.game === game) visitor.game = null;
    }
    if (lobby.game === game) {
      lobby.game = null;
      lobby.state = 'open';
      lobby.activeAt = this.deps.now();
    }
    if (result) lobby.last = { result, seats: new Map([...game.seats].map(([id, s]) => [id, s.seat])) };
    if (lobby.closed) return;
    if (lobby.mode === 'friends') {
      if (result) for (const m of lobby.members) m.link?.send('result', { result: this.resultFor(lobby, m.visitor)! });
      if (!this.accepting) return this.closeLobby(lobby, 'restarting');
      this.broadcast(lobby);
    }
  }

  private leaveGameOf(visitor: Visitor): void {
    const held = visitor.game;
    if (!held) return;
    if (held.game.mode === 'friends') {
      this.releaseGame(visitor);
      if (visitor.lobby) this.broadcast(visitor.lobby);
      return;
    }
    this.stopLeftGame(held.game, 'the player left');
  }

  /**
   * A friends' game is no longer this visitor's (they left it, or the lobby); their seat plays on
   * to the end. When no seated person holds it any more, it stops at once, as a solo game does:
   * whether anyone is connected does not matter, so a dropped connection never ends a game.
   */
  private releaseGame(visitor: Visitor): void {
    const game = visitor.game?.game;
    if (!game) return;
    visitor.game = null;
    const held = [...game.seats.keys()].some((id) => this.visitors.get(id)?.game?.game === game);
    if (!held && !game.over) this.stopLeftGame(game, 'everyone left');
  }

  /** Stops a game everyone left: `ended_early` left, and its result at once. */
  private stopLeftGame(game: LobbyGame, why: string): void {
    game.endedEarly = 'left';
    this.options.tables.setEndedEarly(game.gameId, 'left');
    this.options.games.byRoomId(game.roomId)?.interrupt('room_closed', why);
    // The interrupt is saved at once; the result need not wait for the settle's promise.
    this.guard(`Making the result of game ${game.gameId}`, () => this.settle(game));
  }

  // ---------------------------------------------------------------- guards

  /** Why no new game may start now, if one may not: the whole site, or this address. */
  private newGameRefusal(address: string, now: number): PlayBusyWhy | null {
    if (this.siteRefusal(now)) return 'site';
    const key = addressKey(address);
    if ([...this.running].filter((g) => g.address === key).length >= this.play.limits.perAddress.games) return 'address';
    if (!this.limits.mayStart(address, now)) return 'address';
    return null;
  }

  /** The guard that refuses new games now, if any. */
  private siteRefusal(now: number): 'games' | 'allGames' | 'loopDelay' | 'disk' | null {
    const limits = this.play.limits;
    if (this.running.size >= limits.allGames) return 'allGames';
    if (this.gamesWithPeople(now) >= limits.games) return 'games';
    const loop = this.options.readings.loopDelayMs();
    if (loop !== null && loop > limits.loopDelayMs) return 'loopDelay';
    const free = this.options.readings.freeMegabytes();
    if (free !== null && free < limits.minFreeMegabytes) return 'disk';
    return null;
  }

  /** Games started in the last 10 seconds, or with a person playing now or in the last 20 seconds. */
  private gamesWithPeople(now: number): number {
    this.seePeople(now);
    const counts = (g: LobbyGame) => now - g.startedAt < this.timing.launchCountsMs || (g.playingAt !== null && now - g.playingAt < this.timing.countsAfterMs);
    return [...this.running].filter(counts).length;
  }

  /** Reads each running game's seats: the last key press, and whether someone plays now (an open connection alone does not). */
  private seePeople(now: number): void {
    for (const game of this.running) {
      const seats = this.options.games.byRoomId(game.roomId)?.activity() ?? [];
      let playing = false;
      for (const seat of seats) {
        if (seat.lastPressAt !== null && (game.pressedAt === null || seat.lastPressAt > game.pressedAt)) game.pressedAt = seat.lastPressAt;
        if (seat.connected && seat.out) game.pressedAt = now;
        if (seat.connected && (seat.out || (seat.lastPressAt !== null && now - seat.lastPressAt < this.timing.abandonMs))) playing = true;
      }
      if (playing) game.playingAt = now;
    }
  }

  /** A play game in which nobody has pressed a key for a minute stops: nobody plays it, so it changes nothing for anyone. */
  private abandonGames(now: number): void {
    this.seePeople(now);
    for (const game of [...this.running]) {
      if (now - Math.max(game.startedAt, game.pressedAt ?? -Infinity) < this.timing.abandonMs) continue;
      const room = this.options.games.byRoomId(game.roomId);
      if (!room) continue;
      game.endedEarly = 'abandoned';
      this.options.tables.setEndedEarly(game.gameId, 'abandoned');
      room.interrupt('room_closed', 'nobody was playing for a minute');
    }
  }

  /** Why play takes nothing new now: the server is shutting down, or the owner paused it. Null while it is open. */
  private closedWhy(): PausedWhy | null {
    if (!this.accepting) return 'restarting';
    return this.deps.sessions.isPaused(PLAY_STUDY_ID) ? 'paused' : null;
  }

  private refuseClosed(): void {
    const why = this.closedWhy();
    if (why) throw fail('play_closed', { why, message: `${PLAY_CLOSED_WORDS[why].title}. ${PLAY_CLOSED_WORDS[why].message}` });
  }

  /** A phone or tablet cannot play: no solo game, no lobby, no join from it. */
  private refuseDevice(tab: string): void {
    const device = this.tabDevices.get(tab);
    if (device && deviceProblems(this.config.device, device).some((p) => !p.canFix)) throw fail('play_device');
  }

  private busy(why: PlayBusyWhy): SessionError {
    this.countDay(this.deps.now());
    this.busyToday[why] += 1;
    return fail('play_busy', { busy: why, message: BUSY_WORDS[why].message });
  }

  private failedStart(error: unknown): SessionError {
    this.deps.log.error('Play: a solo game could not start', error);
    return fail('server', { message: FAILED_START });
  }

  private countDay(now: number): void {
    const day = utcDay(now);
    if (this.busyToday.day !== day) this.busyToday = { day, site: 0, address: 0, lobbies: 0 };
  }

  // ---------------------------------------------------------------- lobbies

  private newLobby(mode: PlayMode, options: LobbyOptions, madeBy: string, now: number, code: string | null): Lobby {
    const lobby: Lobby = {
      id: `l-${randomBytes(6).toString('hex')}`,
      mode,
      code,
      options,
      members: [],
      creator: null,
      removed: new Map(),
      state: 'open',
      game: null,
      last: null,
      madeAt: now,
      activeAt: now,
      madeBy,
      leftOther: new Map(),
      counted: false,
      shared: false,
      closed: false,
    };
    this.lobbies.set(lobby.id, lobby);
    if (code) this.codes.set(code, lobby);
    return lobby;
  }

  private addMember(lobby: Lobby, visitor: Visitor, name: string | null, now: number): void {
    lobby.members.push({ visitor, name, link: null, awaySince: now, ready: false, joinedAt: now });
    visitor.lobby = lobby;
    visitor.home = {};
    this.broadcast(lobby);
  }

  /**
   * The visitor leaves their lobby: they chose to (`left`), they go to another game (`switched`),
   * the creator took them out, or they were away too long.
   */
  private leaveLobby(visitor: Visitor, why: 'left' | 'switched'): void {
    const lobby = visitor.lobby;
    if (!lobby) return;
    const member = lobby.members.find((m) => m.visitor === visitor);
    if (lobby.mode === 'solo') {
      visitor.lobby = null;
      if (!lobby.game) this.lobbies.delete(lobby.id);
      return;
    }
    if (member) this.removeMember(lobby, member, why);
  }

  private removeMember(lobby: Lobby, member: Member, why: 'left' | 'switched' | 'away' | 'by_creator'): void {
    const visitor = member.visitor;
    lobby.members = lobby.members.filter((m) => m !== member);
    if (visitor.lobby === lobby) visitor.lobby = null;
    // Leaving friends frees the visitor from the running game; the seat plays on to the end.
    if (visitor.game?.game.lobby === lobby) this.releaseGame(visitor);
    const code = lobby.code!;
    if (why === 'by_creator') {
      const id = `r-${randomBytes(4).toString('hex')}`;
      const letter = this.letterOf(lobby, member);
      lobby.removed.set(id, { visitor: visitor.id, label: member.name ?? `Player ${letter}` });
      visitor.home = { removed: { code, why: 'by_creator' } };
      member.link?.send('closed', { why: 'removed', message: removedMessage('by_creator', code) });
    } else if (why === 'away') {
      visitor.home = { removed: { code, why: 'away' } };
    } else if (why === 'left') {
      visitor.home = lobby.members.length ? { left: { code } } : {};
    }
    member.link?.close();
    member.link = null;
    if (lobby.members.length === 0) return this.closeLobby(lobby, 'empty');
    if (lobby.creator === visitor) lobby.creator = lobby.members.reduce((a, b) => (b.joinedAt < a.joinedAt ? b : a)).visitor;
    this.broadcast(lobby);
  }

  /**
   * Closes a lobby: its members go home with the reason. Its code is not given out again for a
   * day if anyone joined it; the code of a lobby only its maker saw goes back into use. A lobby
   * nobody joined the room of closes `unattached`: nobody hears it, and its maker goes home.
   */
  private closeLobby(lobby: Lobby, why: LobbyEnd): void {
    if (lobby.closed) return;
    lobby.closed = true;
    this.lobbies.delete(lobby.id);
    if (lobby.code) {
      this.codes.delete(lobby.code);
      if (lobby.shared) this.retire(lobby.code);
    }
    const said = why === 'unattached' ? null : why;
    const message = lobby.code && said ? lobbyClosedMessage(said, lobby.code, this.play.limits) : '';
    for (const member of lobby.members) {
      const visitor = member.visitor;
      if (visitor.lobby === lobby) visitor.lobby = null;
      if (lobby.code && said) {
        const last = said === 'restarting' ? this.resultFor(lobby, visitor) : null;
        visitor.home = { closed: { code: lobby.code, why: said }, ...(last ? { lastResult: last } : {}) };
      } else if (lobby.code) {
        visitor.home = {};
      }
      if (member.link) {
        if (said) member.link.send('closed', { why: said, message });
        member.link.close();
        member.link = null;
      }
    }
    if (lobby.mode === 'friends') this.lobbyLog.closed.set(why, (this.lobbyLog.closed.get(why) ?? 0) + 1);
  }

  /** The code is not given out again for a day; past RETIRED_CODES_MAX the oldest goes first (the map keeps insertion order). */
  private retire(code: string): void {
    this.retiredCodes.delete(code);
    this.retiredCodes.set(code, this.deps.now());
    if (this.retiredCodes.size > (this.options.retiredCodesMax ?? RETIRED_CODES_MAX)) this.retiredCodes.delete(this.retiredCodes.keys().next().value!);
  }

  /** Friends lobbies that count toward the limits: someone has joined their room. */
  private countedLobbies(): Lobby[] {
    return [...this.lobbies.values()].filter((l) => l.mode === 'friends' && l.counted);
  }

  /** One log line a minute with the lobbies made and closed, instead of two lines a lobby. */
  private logLobbies(now: number, flush = false): void {
    const log = this.lobbyLog;
    if (!flush && now - log.since < this.timing.lobbyLogMs) return;
    const closed = [...log.closed.values()].reduce((a, b) => a + b, 0);
    if (log.made || closed) {
      const why = [...log.closed].map(([reason, n]) => `${n} ${reason}`).join(', ');
      this.deps.log.info(`Play: ${log.made} friends' game(s) made and ${closed} closed${why ? ` (${why})` : ''} since the last count`);
    }
    this.lobbyLog = { made: 0, closed: new Map(), since: now };
  }

  /** Members away too long leave; lobbies idle or too old close; solo lobbies with no game are forgotten. */
  private sweepLobbies(now: number): void {
    const { lobbyIdleMinutes, lobbyHours } = this.play.limits;
    for (const lobby of [...this.lobbies.values()]) {
      if (lobby.mode === 'solo') {
        if (!lobby.game && now - lobby.activeAt >= this.timing.soloForgetMs) {
          this.lobbies.delete(lobby.id);
          for (const m of lobby.members) if (m.visitor.lobby === lobby) m.visitor.lobby = null;
        }
        continue;
      }
      if (!lobby.counted && now - lobby.madeAt >= this.timing.unattachedMs) {
        this.closeLobby(lobby, 'unattached');
        continue;
      }
      for (const member of [...lobby.members]) {
        const playing = member.visitor.game?.game === lobby.game && lobby.game !== null;
        if (member.link === null && member.awaySince !== null && !playing && now - member.awaySince >= this.timing.awayRemoveMs) {
          this.removeMember(lobby, member, 'away');
          if (lobby.closed) break;
        }
      }
      if (lobby.closed || lobby.game || lobby.state !== 'open') continue;
      if (now - lobby.madeAt >= lobbyHours * 3_600_000) this.closeLobby(lobby, 'expired');
      else if (now - lobby.activeAt >= lobbyIdleMinutes * 60_000) this.closeLobby(lobby, 'idle');
    }
  }

  private forget(now: number): void {
    // Oldest first: stop at the first code still retired.
    for (const [code, at] of this.retiredCodes) {
      if (now - at < this.timing.codeRetiredMs) break;
      this.retiredCodes.delete(code);
    }
    for (const visitor of [...this.visitors.values()]) {
      const quiet = !visitor.lobby && !visitor.game && !visitor.starting && now - visitor.activeAt >= this.timing.visitorForgetMs;
      if (quiet) {
        this.visitors.delete(visitor.id);
        this.byHash.delete(visitor.tokenHash);
      }
    }
  }

  /** A code no open lobby has and none closed in the last 24 hours had. */
  private newCode(): string {
    for (;;) {
      const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[this.pick(CODE_ALPHABET.length)]).join('');
      if (!this.codes.has(code) && !this.retiredCodes.has(code)) return code;
    }
  }

  // ---------------------------------------------------------------- views

  /** Members in seat order: the creator first, then by when they joined. */
  private ordered(lobby: Lobby): Member[] {
    const creator = lobby.members.find((m) => m.visitor === lobby.creator);
    const others = lobby.members.filter((m) => m !== creator).sort((a, b) => a.joinedAt - b.joinedAt);
    return creator ? [creator, ...others] : others;
  }

  private letterOf(lobby: Lobby, member: Member): string {
    return letterAt(this.ordered(lobby).indexOf(member) + 1);
  }

  private viewFor(lobby: Lobby, member: Member): LobbyView {
    const now = this.deps.now();
    const members = this.ordered(lobby);
    const places: LobbyPlace[] = members.map((m, i) => ({
      seat: i + 1,
      letter: String.fromCharCode(65 + i),
      kind: 'person',
      name: m.name,
      away: m.link === null,
      ready: m === members[0] ? true : m.ready,
    }));
    const preset = lobby.options.fill === null ? null : this.play.solo.presets.find((p) => p.id === lobby.options.fill);
    for (let seat = members.length + 1; seat <= lobby.options.size; seat++) {
      const letter = String.fromCharCode(64 + seat);
      if (!preset) places.push({ seat, letter, kind: 'empty' });
      else {
        const kind = preset.seats?.[seat - members.length - 1];
        places.push({ seat, letter, kind: 'computer', label: kind ? (this.play.kinds[kind]?.label ?? kind) : SURPRISE_PLACE });
      }
    }
    const seated = this.toSeat(lobby, now);
    const canStart = lobby.state === 'open' && !lobby.game && (seated.length >= 2 || lobby.options.fill !== null);
    const view: LobbyView = {
      code: lobby.code!,
      options: { ...lobby.options },
      state: lobby.state,
      places,
      you: members.indexOf(member) + 1,
      creator: 1,
      canStart,
      startNote: this.startNote(lobby, members, canStart),
      last: this.resultFor(lobby, member.visitor),
    };
    const other = lobby.leftOther.get(member.visitor.id);
    const otherLobby = other ? this.codes.get(other) : undefined;
    if (other && otherLobby && !otherLobby.closed && otherLobby.members.length < otherLobby.options.size) view.leftOther = { code: other };
    if (member.visitor === lobby.creator) view.removed = [...lobby.removed].map(([id, r]) => ({ id, label: r.label }));
    return view;
  }

  private startNote(lobby: Lobby, members: Member[], canStart: boolean): string | null {
    if (lobby.state !== 'open' || lobby.game) return null;
    if (!canStart) return START_REFUSED_WORDS.too_few;
    const called = (m: Member) => m.name ?? `Player ${String.fromCharCode(65 + members.indexOf(m))}`;
    const notReady = members.slice(1).filter((m) => !m.ready);
    const lines: string[] = [];
    if (notReady.length) {
      lines.push(`${listAnd(notReady.map(called))} ${notReady.length === 1 ? 'is' : 'are'} not ready yet. Start leaves out players who are not ready; they can play the next game.`);
    }
    for (const m of members) if (m.link === null) lines.push(`${called(m)} is away.`);
    return lines.length ? lines.join(' ') : null;
  }

  /** The lobby's last result as this visitor sees it (their seat in it, or none). */
  private resultFor(lobby: Lobby, visitor: Visitor): PlayResult | null {
    if (!lobby.last) return null;
    return { ...lobby.last.result, you: lobby.last.seats.get(visitor.id) ?? null };
  }

  /** Sends the view to every member connected (but `except`, who has just had it). */
  private broadcast(lobby: Lobby, except?: Member): void {
    if (lobby.closed || lobby.mode !== 'friends') return;
    for (const m of lobby.members) if (m !== except && m.link) m.link.send('lobby', this.viewFor(lobby, m));
  }

  private started(game: LobbyGame, seat: SeatOf) {
    return {
      game: { roomId: game.roomId, gameId: game.gameId, seat: seat.seat },
      token: seat.token,
      rules: game.rules,
      players: game.players.map((p) => ({ ...p })),
      ...(seat.seatNote ? { seatNote: seat.seatNote } : {}),
    };
  }

  // ---------------------------------------------------------------- visitors and places

  /** The answer to an action: the visitor's token (made now, or as presented) and its place. */
  private answer(request: PlayRequest, visitor: Visitor): PlayAnswer {
    return { token: request.token!, place: this.placeOf(visitor, request.gameToken ?? null) };
  }

  private placeOf(visitor: Visitor, gameToken: string | null): PlayPlace {
    const held = visitor.game;
    if (held) {
      const owned = gameToken !== null && this.deps.db.tokens.sessionFor(hashToken(gameToken)) === held.seat.sessionId;
      const token = this.deps.sessions.browserToken(held.seat.sessionId, owned ? gameToken : held.seat.token);
      return { at: 'game', mode: held.game.mode, ...this.started(held.game, { ...held.seat, token }) };
    }
    const lobby = visitor.lobby;
    if (lobby?.mode === 'friends') return { at: 'lobby', code: lobby.code! };
    if (lobby?.mode === 'solo' && lobby.last) return { at: 'result', result: this.resultFor(lobby, visitor)!, again: { preset: lobby.options.fill!, rules: lobby.options.rules } };
    if (!visitor.home.lastResult && gameToken) {
      const rebuilt = this.rebuilt(visitor, gameToken);
      if (rebuilt) return rebuilt;
    }
    return { at: 'home', ...visitor.home };
  }

  /**
   * A game the browser holds a token of, that this process does not know (it restarted, or a
   * crash was recovered): its result from the database, without names. Solo: the result screen
   * again (Play again works); friends: home, with the result.
   */
  private rebuilt(visitor: Visitor, gameToken: string): PlayPlace | null {
    const sessionId = this.deps.db.tokens.sessionFor(hashToken(gameToken));
    const session = sessionId ? this.deps.db.sessions.byId(sessionId) : undefined;
    if (!session?.gameId || session.studyId !== PLAY_STUDY_ID || session.step !== 'done' || this.ownGames.has(session.gameId)) return null;
    const seat = this.options.tables.seats(session.gameId).find((s) => s.seat === session.seat);
    if (!seat || seat.visitorId !== visitor.id) return null;
    const result = playResult({ db: this.deps.db, tables: this.options.tables, play: this.play, gameId: session.gameId, you: seat.seat });
    const meta = this.options.tables.game(session.gameId);
    if (!result || !meta) return null;
    if (meta.mode === 'friends') return { at: 'home', ...visitor.home, lastResult: result };
    const rule = this.rule(meta.rules);
    const preset = this.play.solo.presets.find((p) => p.id === meta.preset);
    if (!rule || !preset) return { at: 'home', ...visitor.home, lastResult: result };
    const lobby = this.newLobby('solo', { size: this.condition(rule).settings.group.size, rules: rule.id, fill: preset.id }, 'unknown', this.deps.now(), null);
    this.addMember(lobby, visitor, null, this.deps.now());
    lobby.creator = visitor;
    lobby.last = { result, seats: new Map([[visitor.id, seat.seat]]) };
    return { at: 'result', result, again: { preset: preset.id, rules: rule.id } };
  }

  /** What the visitor's other tab has open: its game (also during a friends' game, whose lobby stays open), its lobby, or nothing. */
  private openConnection(visitor: Visitor): 'game' | 'lobby' | null {
    const held = visitor.game;
    if (held && this.deps.live.game(held.game.gameId)?.seats.some((s) => s.sessionId === held.seat.sessionId && s.connected)) return 'game';
    const member = visitor.lobby?.members.find((m) => m.visitor === visitor);
    return member?.link ? 'lobby' : null;
  }

  /** The visitor's lobby and game move to `tab`: the old tab's lobby connection is told and closed, and so is its game connection. */
  private moveTo(visitor: Visitor, tab: string): void {
    visitor.tab = tab;
    const member = visitor.lobby?.members.find((m) => m.visitor === visitor);
    if (member?.link) {
      member.link.close({ kind: 'taken_over' });
      member.link = null;
      member.awaySince = this.deps.now();
    }
    if (visitor.game) this.deps.sessions.moveTab(visitor.game.seat.sessionId, tab);
  }

  /** The visitor a request comes from (null: none yet), checking its tab. */
  private actor(request: PlayRequest, required: boolean): Visitor | null {
    if (!request.tab) throw fail('invalid', { message: NO_TAB_MESSAGE });
    if (!request.token) {
      if (required) throw fail('no_session', { message: PLAY_NO_VISITOR });
      return null;
    }
    const visitor = this.visitorFor(request.token);
    if (!visitor) throw fail('no_session', { message: PLAY_NO_VISITOR });
    visitor.tab ??= request.tab;
    if (visitor.tab !== request.tab) throw fail('taken_over', { message: PLAY_TAKEN_OVER });
    this.touch(visitor);
    return visitor;
  }

  private visitorFor(token: string): Visitor | undefined {
    const hash = hashToken(token);
    const known = this.byHash.get(hash);
    if (known) return this.visitors.get(known);
    const row = this.options.tables.visitorByHash(hash);
    if (!row) return undefined;
    const visitor: Visitor = { id: row.id, tokenHash: hash, tab: null, lobby: null, game: null, home: {}, starting: false, seenWrittenAt: row.seenAt, activeAt: this.deps.now() };
    this.visitors.set(visitor.id, visitor);
    this.byHash.set(hash, visitor.id);
    return visitor;
  }

  private makeVisitor(request: PlayRequest, now: number): Visitor {
    const token = newToken();
    const id = `v-${randomBytes(8).toString('hex')}`;
    const hash = hashToken(token);
    this.options.tables.addVisitor(id, hash, now);
    this.limits.madeVisitor(request.address, now);
    const visitor: Visitor = { id, tokenHash: hash, tab: request.tab, lobby: null, game: null, home: {}, starting: false, seenWrittenAt: now, activeAt: now };
    this.visitors.set(id, visitor);
    this.byHash.set(hash, id);
    request.token = token;
    return visitor;
  }

  /** The visitor was here: memory now, play_visitors.seen_at at most every 10 minutes. */
  private touch(visitor: Visitor): void {
    const now = this.deps.now();
    visitor.activeAt = now;
    if (now - visitor.seenWrittenAt < this.timing.seenEveryMs) return;
    visitor.seenWrittenAt = now;
    this.guard('Saving when a visitor was here', () => this.options.tables.seen(visitor.id, now));
  }

  private rememberDevice(tab: string, device: DeviceInfo): void {
    this.tabDevices.delete(tab);
    this.tabDevices.set(tab, device);
    if (this.tabDevices.size > TAB_DEVICES) this.tabDevices.delete(this.tabDevices.keys().next().value!);
  }

  private deviceOf(tab: string): DeviceInfo {
    return this.tabDevices.get(tab) ?? { width: 0, height: 0, mobile: false, pointer: 'fine' };
  }

  // ---------------------------------------------------------------- the play file

  private rule(id: string): PlayRule | undefined {
    return this.play.rules.find((r) => r.id === id);
  }

  private condition(rule: PlayRule): LoadedCondition {
    return this.options.conditions.get(rule.condition)!;
  }

  private optionsFit(options: LobbyOptions): boolean {
    const rule = this.rule(options.rules);
    if (!rule || !this.play.friends.sizes.includes(options.size) || options.size > this.condition(rule).settings.group.size) return false;
    return options.fill === null || this.play.friends.fill.includes(options.fill);
  }

  private checkOptions(options: LobbyOptions): void {
    if (!this.optionsFit(options)) throw fail('invalid', { message: UNKNOWN_CHOICE });
  }

  /** Runs `fn`; an error is logged, never thrown (timers, room hooks). */
  private guard(what: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.deps.log.error(`Play: ${what} failed`, error);
    }
  }
}

/** The letter of a lobby place or seat: 1 is A. */
function letterAt(seat: number): string {
  return String.fromCharCode(64 + seat);
}
