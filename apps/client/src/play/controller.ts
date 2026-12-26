// The play site in this tab (docs/PLAY.md sections 1, 4 and 5): the visitor token, where the
// server says the visitor is (the place), what the person looks at within it (the view: the first
// page, Ready, the pages, practice...), and the lobby connection of a group of friends.
// The place always comes from the server, so a refresh or a second visit lands on the same screen;
// the view and the choices are kept in this tab. Plain TypeScript with a subscribe/getState pair
// for React, like SessionController; the network and the browser come in through `deps`.
import {
  deviceProblems,
  ERROR_MESSAGES,
  nameClash,
  NAME_TAKEN,
  normalizeCode,
  normalizeName,
  type ApiError,
  type ApiErrorCode,
  type DeviceInfo,
  type DeviceProblem,
  type LobbyClientMessage,
  type LobbyClientMessages,
  type LobbyOptions,
  type LobbyView,
  type PausedWhy,
  type PlayAnswer,
  type PlayBusyWhy,
  type PlayPlace,
  type PlayResult,
  type PublicPlayConfig,
  type VisitResponse,
} from '@river/shared';
import type { ApiResult } from '../net/api.js';
import type { LobbyConnection, LobbyConnectionState, LobbyConnector } from '../net/lobby.js';
import type { LostHow } from '../net/queue.js';
import { backoff, Waker } from '../session/retry.js';
import type { PlayApi, PlayAuth } from './api.js';
import type { PlayStorage } from './storage.js';
import { lobbyChanges } from './words.js';

/** A place the person can be in, but another tab. */
export type Place = Exclude<PlayPlace, { at: 'other_tab' }>;
export type GamePlace = Extract<PlayPlace, { at: 'game' }>;

/** What the person looks at within their place. Solo views fit the first page and a solo result; lobby views fit a lobby. */
export type PlayView =
  /** The place's own screen: the first page, the result, the lobby, the game. */
  | { name: 'main' }
  /**
   * How to play: the pages of the chosen rules (solo, then Ready) or of the lobby's rules (then the
   * lobby). `from`: opened from Ready (its How to play), so Leave How to play goes back there.
   */
  | { name: 'pages'; for: 'solo' | 'lobby'; from?: 'ready' }
  /** Ready to play, with the choice of computer players and rules. */
  | { name: 'ready' }
  | { name: 'practice'; for: 'solo' | 'lobby' }
  | { name: 'create' }
  /** An invite link's page (/j/<code>). */
  | { name: 'join'; code: string }
  /** No room for a new game now. */
  | { name: 'busy'; why: PlayBusyWhy }
  /** The window is too narrow to play; goes back to `back` once it is wide enough. */
  | { name: 'narrow'; back: PlayView }
  /** A friends' game that has just ended, before the lobby. */
  | { name: 'last'; gameId: string };

export type PlayScreen =
  | { name: 'opening' }
  /** A phone or tablet: the game needs a keyboard. `code` is the invite link's. */
  | { name: 'phone'; code: string | null }
  /**
   * Play is paused by the owner, or the site is being updated. `back` is the view it goes on to
   * once play is open again; null when it covers the page's opening, which then opens as usual.
   */
  | { name: 'closed'; why: PausedWhy; back: PlayView | null; still?: boolean }
  /** Another tab has the visitor's game or group (`has`; null when this tab cannot tell). */
  | { name: 'other_tab'; has: 'lobby' | 'game' | null }
  | { name: 'error'; title: string; lines: string[] }
  | { name: 'place'; place: Place; view: PlayView };

export type PlayAction = 'solo' | 'again' | 'create' | 'join' | 'leave' | 'leave_game';

export interface LobbyState {
  code: string;
  view: LobbyView | null;
  connection: LobbyConnectionState;
  lostHow: LostHow | null;
  /** Why the last Start did not start, until the next Start or the next game. */
  refused: string | null;
  /** What just changed, for the polite live region ("Sam joined."). */
  said: string | null;
  /** The last game's result as the lobby sent it. */
  result: PlayResult | null;
  /** The last message could not be sent: the connection was down. */
  unsent: boolean;
  /** The name sent with the join that the lobby left out (another member has it), with why; the name field says so. */
  nameLeftOut: { name: string; problem: string } | null;
}

export interface Choice {
  preset: string;
  rules: string;
}

export interface PlayState {
  screen: PlayScreen;
  config: PublicPlayConfig | null;
  /** The group and rules for a game with computer players (kept in this tab). */
  choice: Choice;
  /** Set while the server cannot be reached and the next try is waiting. */
  reconnecting: { attempt: number; nextTryAt: number } | null;
  /** One short line about what just happened, cleared when the screen changes. */
  notice: string | null;
  /** The action on its way: its button waits. */
  busy: PlayAction | null;
  /** What went wrong with the last action, shown where it was pressed. */
  problem: { action: PlayAction; error: ApiErrorCode; message: string } | null;
  /** A code typed (or from a link) that the first page's field shows. */
  codeDraft: string;
  lobby: LobbyState | null;
  /** The code of a lobby this tab was in that the server no longer knows (it was restarted): said once on the first page. */
  gone: string | null;
  /** A friends' game the lobby has just started (the chime, the tab title), until its screen has said so. */
  starting: string | null;
}

export interface PlayDeps {
  api: PlayApi;
  connectLobby: LobbyConnector;
  tab: string;
  device(): DeviceInfo;
  storage: PlayStorage;
  /** The address the page was opened at (location.pathname). */
  path: string;
  /**
   * The page was reloaded (not opened afresh): only then does it go back to the screen this tab
   * had open (Ready, Create...). Opening the site's address again starts on the first page.
   */
  reloaded?: boolean;
  /** Puts another address in the bar without a reload (/j/<code> becomes / once joined). */
  replaceUrl(path: string): void;
  now(): number;
  /** A game with friends is starting: the chime, the tab title. */
  onGameStarting?(): void;
}

export const PLAY_NOTICES = {
  outOfDate: 'This page was out of date, so it has been brought up to date.',
  /** Try again on the closed screen, while play is still closed. */
  stillClosed: {
    paused: 'Play is still closed. This page checks again by itself.',
    restarting: 'The game is still being updated. This page goes on by itself.',
  } satisfies Record<PausedWhy, string>,
} as const;

/** After Continue on a game's result, its place is asked for this often while the result is made. */
export const RESULT_POLL_MS = 1000;
const RESULT_POLLS = 20;

const INVITE = /^\/j\/([^/]*)\/?$/;

export class PlayController {
  private state: PlayState;
  private listeners = new Set<() => void>();
  private waker = new Waker();
  private token: string | null;
  private latest = 0;
  private disposed = false;
  private checking = false;
  private connection: LobbyConnection | null = null;
  /** Stands for the connection opened last: messages from an older one are ignored. */
  private connectionId: object | null = null;
  /** The lobby code the connection is for ('' when not known yet). */
  private connectedTo: string | null = null;
  /** The friends' game whose lobby closed while it ran: its lobby is not joined again. */
  private lobbyGoneFor: string | null = null;
  /** The invite link's code, until the visitor has joined (or chose the first page instead). */
  private invite: string | null;
  /** The closed screen's check under way; `asked` once Try again was pressed for it. */
  private closedCheck: { asked: boolean } | null = null;
  /** What the narrow screen does once the window is wide enough (it says the game goes on by itself). */
  private whenWide: (() => void) | null = null;
  /** The name sent with the last join and the lobby it was for, until that lobby's first view says whether it was kept. */
  private sentName: { code: string; name: string } | null = null;

  constructor(private readonly deps: PlayDeps) {
    this.token = deps.storage.visitor();
    if (!deps.reloaded) deps.storage.forgetView();
    const route = INVITE.exec(deps.path);
    const raw = route ? safeDecode(route[1]!) : '';
    this.state = {
      screen: { name: 'opening' },
      config: null,
      choice: deps.storage.choice<Choice>() ?? { preset: '', rules: '' },
      reconnecting: null,
      notice: null,
      busy: null,
      problem: null,
      codeDraft: route && !normalizeCode(raw) ? raw : '',
      lobby: null,
      gone: null,
      starting: null,
    };
    this.invite = route ? normalizeCode(raw) : null;
    if (route && !this.invite) {
      this.state.problem = { action: 'join', error: 'bad_code', message: ERROR_MESSAGES.bad_code };
      deps.replaceUrl('/');
    }
  }

  // ---------------------------------------------------------------- for React

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): PlayState => this.state;

  get tab(): string {
    return this.deps.tab;
  }

  dispose(): void {
    this.disposed = true;
    this.waker.wake();
    this.listeners.clear();
    this.closeLobby();
  }

  // ---------------------------------------------------------------- start, and coming back

  /** Asks the server where this visitor is (it never makes a visitor) and shows it. */
  readonly start = async (takeOver = false): Promise<void> => {
    const op = ++this.latest;
    const result = await this.retrying(() => this.visit(this.auth(), takeOver));
    if (op !== this.latest) return;
    if (!result.ok) return this.showError(result.error, null);
    const { place } = result.value;
    if (this.took(result.value)) this.apply(place, this.firstView(place, this.deps.storage.view<PlayView>()));
  };

  /**
   * The closed screen asks the server again: by itself every 30 seconds (CLOSED_CHECK_MS in its
   * screen), and at once on Try again (`asked`). While play is closed, or the server is out of
   * reach in a restart, the screen stays. Once play is open it goes on to the view it covered, as
   * the server places the visitor now. It never starts a game by itself, since nobody may be
   * watching the tab.
   */
  readonly checkClosed = async (asked = false): Promise<void> => {
    const { screen } = this.state;
    if (screen.name !== 'closed') return;
    // The line under Try again goes, and comes back if play is still closed, so it is said again.
    if (asked && screen.still) this.set({ screen: { ...screen, still: false } });
    if (this.closedCheck) {
      if (asked) {
        this.closedCheck.asked = true;
        this.waker.wake();
      }
      return;
    }
    const check = { asked };
    this.closedCheck = check;
    try {
      const op = ++this.latest;
      // Asked without the visitor token: a visit with it moves the visitor to this tab, so a
      // forgotten tab would take it from the tab in use every time it asked.
      const result = await this.retrying(() => this.visit({ token: null, tab: this.deps.tab, gameToken: null }));
      // The same closed screen (Try again's line may have changed on it).
      const now = this.state.screen;
      if (op !== this.latest || now.name !== 'closed' || now.back !== screen.back) return;
      // A server that is starting answers play_closed itself.
      const closed = result.ok ? result.value.playClosed : result.error.error === 'play_closed' ? (result.error.why ?? now.why) : null;
      if (closed) {
        if (closed !== now.why || (check.asked && !now.still)) this.set({ screen: { ...now, why: closed, ...(check.asked ? { still: true } : {}) } });
        return;
      }
      if (!result.ok) return this.showError(result.error, screen.back);
      // Covering the page's opening: it opens as a page load does.
      if (!screen.back) return await this.start();
      // A visitor is asked for where they are, which takes them from no other tab.
      if (this.token) return await this.refresh(screen.back);
      if (this.took(result.value)) this.apply(result.value.place, screen.back);
    } finally {
      this.closedCheck = null;
    }
  };

  /** "Play here instead": the game or lobby moves to this tab. */
  readonly takeOver = (): Promise<void> => {
    this.set({ screen: { name: 'opening' } });
    return this.start(true);
  };

  /** Asks the server where the visitor is now and goes there. */
  readonly refresh = async (view?: PlayView): Promise<void> => {
    if (!this.token) return this.start();
    const op = ++this.latest;
    const result = await this.retrying(() => this.deps.api.place(this.auth()));
    if (op !== this.latest) return;
    this.answered(result, null, view);
  };

  /**
   * Another tab may have taken over: asked quietly when this tab is looked at again. On the pages
   * with no connection of their own (the first page, a result) there is nothing to take from
   * anyone, so the visit takes this tab back by itself; the server says "other tab" only when the
   * other tab has a lobby or a game open.
   */
  readonly checkTakeover = async (): Promise<void> => {
    const { screen } = this.state;
    if (!this.token || this.checking || this.disposed || screen.name !== 'place') return;
    if (screen.place.at === 'game' || screen.place.at === 'lobby') return;
    this.checking = true;
    const op = this.latest;
    try {
      const result = await this.deps.api.place(this.auth());
      if (op !== this.latest || this.state.screen !== screen) return;
      if (!result.ok && result.kind === 'api' && result.error.error === 'taken_over') await this.start();
    } finally {
      this.checking = false;
    }
  };

  /**
   * Another tab has the visitor's game or group: `has` as the server said, or what this tab had
   * open (it was taken from here). The screen's title says which.
   */
  readonly showOtherTab = (has?: 'lobby' | 'game'): void => {
    ++this.latest;
    const { screen } = this.state;
    const here = screen.name === 'place' && (screen.place.at === 'lobby' || screen.place.at === 'game') ? screen.place.at : screen.name === 'other_tab' ? screen.has : null;
    this.closeLobby();
    this.set({ screen: { name: 'other_tab', has: has ?? here }, busy: null });
  };

  readonly retryNow = (): void => this.waker.wake();

  // ---------------------------------------------------------------- moving between screens

  /** Shows another view of the place the person is in (Ready, the pages...). */
  readonly show = (view: PlayView): void => {
    this.whenWide = null;
    const { screen } = this.state;
    if (screen.name !== 'place' || !fits(screen.place, view)) return;
    // "Make your own group instead": the invite link is put aside.
    if (view.name === 'main') this.forgetInvite();
    this.set({ screen: { ...screen, view }, problem: null });
    this.deps.storage.saveView(view);
  };

  /** Shows `view` if the window is wide enough to play, else asks for a wider window first. */
  readonly showToPlay = (view: PlayView): void => {
    if (this.askForRoom(() => this.show(view))) return;
    this.show(view);
  };

  /**
   * The narrow screen: the window changed size. Once it is wide enough, back to where the person
   * was, and on with what they pressed there (Start, I am ready, Practice...).
   */
  readonly recheckWidth = (): void => {
    const { screen } = this.state;
    if (screen.name !== 'place' || screen.view.name !== 'narrow') return;
    if (this.narrowProblems().length) return;
    const then = this.whenWide;
    this.show(screen.view.back);
    then?.();
  };

  /** Back to the first page: from a result this leaves it (the server's place becomes home); elsewhere it is a view. */
  readonly toFirstPage = (): Promise<void> => {
    const { screen } = this.state;
    if (screen.name === 'place' && screen.place.at === 'result') return this.leave();
    this.show({ name: 'main' });
    return Promise.resolve();
  };

  narrowProblems(): DeviceProblem[] {
    const config = this.state.config;
    if (!config) return [];
    return deviceProblems(config.device, this.deps.device()).filter((p) => p.canFix);
  }

  readonly setChoice = (choice: Choice): void => {
    const valid = this.state.config ? this.validChoice(this.state.config, choice) : choice;
    this.deps.storage.saveChoice(valid);
    this.set({ choice: valid });
  };

  /** The pages of these rules were read or skipped: next time Play with computer players goes straight to Ready. */
  readonly markRead = (rules: string): void => this.deps.storage.markRead(rules);

  hasRead(rules: string): boolean {
    return this.deps.storage.hasRead(rules);
  }

  /** The words the lobby sent when it closed, if this tab heard them. */
  closedWords(code: string): string | null {
    return this.deps.storage.closedWords(code);
  }

  /** The last name typed in this browser, for the name fields. */
  savedName(): string {
    return this.deps.storage.name();
  }

  readonly saveName = (name: string): void => this.deps.storage.saveName(name);

  /** The game's screen has said it is starting. */
  readonly startingSaid = (): void => this.set({ starting: null });

  // ---------------------------------------------------------------- actions

  /** Start the game: a game with the chosen computer players. */
  readonly playSolo = (): Promise<void> => {
    if (this.askForRoom(() => void this.playSolo())) return Promise.resolve();
    const { preset, rules } = this.state.choice;
    return this.act('solo', (auth) => this.deps.api.solo(auth, { preset, rules }), { name: 'main' });
  };

  /** Play again: solo, the same group and rules; friends, back to the lobby and ready. */
  readonly again = (): Promise<void> => {
    if (this.askForRoom(() => void this.again())) return Promise.resolve();
    return this.act('again', (auth) => this.deps.api.again(auth), { name: 'main' });
  };

  readonly createLobby = (options: LobbyOptions): Promise<void> => this.act('create', (auth) => this.deps.api.lobbies(auth, options), { name: 'main' });

  /**
   * Join a friends' game by its code or invite link. What is not a code is said here without
   * asking, so it never counts as a wrong code. The name is sent only when it passes the rule.
   */
  readonly join = (code: string, name?: string): Promise<void> => {
    const normalized = normalizeCode(code);
    if (!normalized) {
      this.set({ problem: { action: 'join', error: 'bad_code', message: ERROR_MESSAGES.bad_code } });
      return Promise.resolve();
    }
    const typed = name ?? this.deps.storage.name();
    const checked = typed ? normalizeName(typed) : null;
    const wanted = checked?.ok ? checked.name : null;
    // A name that looks like the page's own labels would be left out anyway, so it is not sent.
    const request = { code: normalized, ...(wanted && !nameClash(wanted, []) ? { name: wanted } : {}) };
    // The lobby's first view tells whether the name was kept; its name field says so if not.
    this.sentName = wanted ? { code: normalized, name: wanted } : null;
    return this.act('join', (auth) => this.deps.api.join(auth, request), { name: 'main' });
  };

  /** Leave the solo result or the group (the lobby): to the first page. */
  readonly leave = (): Promise<void> => this.act('leave', (auth) => this.deps.api.leave(auth), { name: 'main' });

  /** "Leave the game" in the game: solo, the game stops and its result shows; friends, back to the lobby. The game screen has closed its connection. */
  readonly leaveGame = (): Promise<void> => this.act('leave_game', (auth) => this.deps.api.leaveGame(auth), { name: 'main' });

  /**
   * Continue on the game's own result card. The server makes the result once the game has
   * settled, a moment after its end, so the place is asked again until it has moved on.
   */
  readonly gameOver = async (gameId: string): Promise<void> => {
    for (let poll = 0; poll < RESULT_POLLS && !this.disposed; poll++) {
      const op = ++this.latest;
      const result = await this.retrying(() => this.deps.api.place(this.auth()));
      if (op !== this.latest) return;
      if (!result.ok || !atGame(result.value.place, gameId)) return this.answered(result, null, afterGame(result, gameId));
      await this.waker.sleep(RESULT_POLL_MS);
    }
  };

  /** The game's room is gone or would not take this tab: go where the visitor is now, if that is not this game. */
  readonly checkGame = async (gameId: string): Promise<void> => {
    const op = ++this.latest;
    const result = await this.retrying(() => this.deps.api.place(this.auth()));
    if (op !== this.latest) return;
    if (result.ok && atGame(result.value.place, gameId)) return;
    this.answered(result, null, afterGame(result, gameId));
  };

  // ---------------------------------------------------------------- the lobby

  readonly sendName = (name: string): boolean => this.send('name', { name });
  readonly sendReady = (ready: boolean): boolean => {
    if (ready && this.askForRoom(() => this.sendReady(true))) return false;
    return this.send('ready', { ready });
  };
  readonly sendOptions = (options: LobbyOptions): boolean => this.send('options', options);
  readonly sendStart = (): boolean => {
    if (this.askForRoom(() => this.sendStart())) return false;
    this.setLobby({ refused: null });
    return this.send('start', {});
  };
  readonly sendRemove = (seat: number): boolean => this.send('remove', { seat });
  readonly sendAllow = (id: string): boolean => this.send('allow', { id });

  private send<K extends LobbyClientMessage>(type: K, payload: LobbyClientMessages[K]): boolean {
    const sent = this.connection?.send(type, payload) ?? false;
    this.setLobby({ unsent: !sent });
    return sent;
  }

  // ---------------------------------------------------------------- internals

  private auth(): PlayAuth {
    return { token: this.token, tab: this.deps.tab, gameToken: this.deps.storage.gameToken() };
  }

  private visit(auth: PlayAuth, takeOver = false): Promise<ApiResult<VisitResponse>> {
    return this.deps.api.visit(auth, { tab: this.deps.tab, device: this.deps.device(), ...(takeOver ? { takeOver: true } : {}) });
  }

  /** Keeps what a visit answered: the token, the config, a choice that fits it. False when the device cannot play (the phone page shows). */
  private took(answer: VisitResponse): boolean {
    const { token, deviceProblems: problems } = answer;
    // The same config keeps its object, so a game on screen is not drawn and joined again.
    const config = this.state.config && JSON.stringify(this.state.config) === JSON.stringify(answer.config) ? this.state.config : answer.config;
    this.keepToken(token);
    if (!token) this.deps.storage.forgetLobbyCode();
    const choice = this.validChoice(config, this.state.choice);
    this.deps.storage.saveChoice(choice);
    this.set({ config, choice });
    if (!problems.some((p) => !p.canFix)) return true;
    this.set({ screen: { name: 'phone', code: this.invite } });
    return false;
  }

  private keepToken(token: string | null): void {
    if (token === this.token) return;
    this.token = token;
    if (token) this.deps.storage.saveVisitor(token);
    else this.deps.storage.forgetVisitor();
  }

  /** When the window is too narrow to play: the narrow screen, which does `then` once it is wide enough. True if it asked. */
  private askForRoom(then: () => void): boolean {
    if (!this.narrowProblems().length) return false;
    this.show({ name: 'narrow', back: this.currentView() });
    this.whenWide = then;
    return true;
  }

  /** The view the person is on, or the one the closed screen covers. */
  private currentView(): PlayView {
    const { screen } = this.state;
    if (screen.name === 'closed' && screen.back) return screen.back;
    return screen.name === 'place' ? screen.view : { name: 'main' };
  }

  private validChoice(config: PublicPlayConfig, choice: Choice): Choice {
    const preset = config.presets.some((p) => p.id === choice.preset) ? choice.preset : config.presets[0]!.id;
    const rules = config.rules.some((r) => r.id === choice.rules) ? choice.rules : config.rules[0]!.id;
    return { preset, rules };
  }

  /** The view a page load starts on: the invite link's page, or the view this tab had open. */
  private firstView(place: PlayPlace, saved: PlayView | null): PlayView {
    if (this.invite) {
      if (place.at === 'lobby' && place.code === this.invite) {
        this.forgetInvite();
        return { name: 'main' };
      }
      if (place.at !== 'game') return { name: 'join', code: this.invite };
    }
    // Choose was a screen of its own before the choice moved onto Ready: a tab that had it open goes to Ready.
    if ((saved as { name: string } | null)?.name === 'choose') return { name: 'ready' };
    return saved ?? { name: 'main' };
  }

  private forgetInvite(): void {
    if (!this.invite) return;
    this.invite = null;
    this.deps.replaceUrl('/');
  }

  /** Runs an action and goes where its answer says. */
  private async act(action: PlayAction, call: (auth: PlayAuth) => Promise<ApiResult<PlayAnswer>>, view: PlayView): Promise<void> {
    if (this.state.busy) return;
    const op = ++this.latest;
    this.set({ busy: action, problem: null });
    // A join's "too many tries" is an answer to show, not a wait.
    const result = await this.retrying(() => call(this.auth()), action !== 'join');
    if (op !== this.latest) return this.set({ busy: null });
    this.set({ busy: null });
    this.answered(result, action, view);
  }

  private answered(result: Exclude<ApiResult<PlayAnswer>, { kind: 'network' }>, action: PlayAction | null, view?: PlayView): void {
    if (result.ok) {
      this.keepToken(result.value.token);
      if (action === 'join') this.forgetInvite();
      return this.apply(result.value.place, view);
    }
    this.actionFailed(result.error, action);
  }

  private actionFailed(error: ApiError, action: PlayAction | null): void {
    const here = this.currentView();
    switch (error.error) {
      case 'taken_over':
        return this.showOtherTab();
      case 'no_session':
        // The server does not know this visitor (any more): start afresh as a new one.
        this.keepToken(null);
        void this.start();
        return;
      case 'play_closed':
        return this.set({ screen: { name: 'closed', why: error.why ?? 'paused', back: here } });
      case 'play_device':
        return this.set({ screen: { name: 'phone', code: this.invite } });
      case 'in_game':
        if (action === 'join') return this.problem(action, error);
        void this.refresh();
        return;
      case 'invalid':
        // The site's choices changed since this page loaded.
        void this.start().then(() => this.set({ notice: PLAY_NOTICES.outOfDate }));
        return;
      case 'play_busy':
        if (action === 'solo' || action === 'again') return this.show({ name: 'busy', why: error.busy ?? 'site' });
        return this.problem(action, error);
      default:
        if (action) return this.problem(action, error);
        return this.showError(error, here);
    }
  }

  private problem(action: PlayAction | null, error: ApiError): void {
    if (!action) return;
    this.set({ problem: { action, error: error.error, message: error.message } });
  }

  private showError(error: ApiError, back: PlayView | null): void {
    if (error.error === 'play_closed') return this.set({ screen: { name: 'closed', why: error.why ?? 'restarting', back } });
    if (error.error === 'taken_over') return this.showOtherTab();
    this.set({
      screen: {
        name: 'error',
        title: error.error === 'server' ? 'The server had a problem' : 'Something went wrong',
        lines: [error.message],
      },
    });
  }

  /** Shows a place the server gave. `view` is what to look at in it; by default the view open now, if it still fits. */
  private apply(place: PlayPlace, view?: PlayView): void {
    if (place.at === 'other_tab') return this.showOtherTab(place.has);
    if (place.at === 'game') this.deps.storage.saveGameToken(place.game.gameId, place.token);
    if (place.at === 'lobby') this.deps.storage.saveLobbyCode(place.code);
    else if (place.at === 'home') {
      // A lobby this tab was in, that the server answers nothing about: it was forgotten in a restart.
      const known = this.deps.storage.lobbyCode();
      if (known && !place.left && !place.closed && !place.removed) this.set({ gone: known });
      else if (place.left || place.closed || place.removed) this.set({ gone: null });
      this.deps.storage.forgetLobbyCode();
    } else if (place.at === 'result') {
      this.deps.storage.forgetLobbyCode();
      // Ready (Try other computer players) and Try again start from the group just played.
      this.setChoice(place.again);
    }
    if (place.at !== 'home' && this.state.gone) this.set({ gone: null });
    const before = this.state.screen;
    const kept = before.name === 'place' && samePlace(before.place, place) ? before.view : { name: 'main' as const };
    let next = view && fits(place, view) ? view : fits(place, kept) ? kept : { name: 'main' as const };
    if (next.name === 'narrow' && !this.narrowProblems().length) next = fits(place, next.back) ? next.back : { name: 'main' };
    if (next.name !== 'narrow') this.whenWide = null;
    // The same game again (asked while its result is made): the game screen stays as it is.
    if (before.name === 'place' && before.place.at === 'game' && place.at === 'game' && sameGameTicket(before.place, place) && next.name === 'main') {
      this.syncLobby();
      return;
    }
    this.deps.storage.saveView(next);
    this.set({ screen: { name: 'place', place, view: next } });
    this.syncLobby();
  }

  /** The lobby whose connection should be open: the visitor's friends' lobby, also during its game (to hear the result). */
  private lobbyWanted(): string | null {
    const { screen } = this.state;
    if (screen.name !== 'place') return null;
    if (screen.place.at === 'lobby') return screen.place.code;
    if (screen.place.at === 'game' && screen.place.mode === 'friends' && this.lobbyGoneFor !== screen.place.game.gameId) {
      return this.connectedTo ?? this.deps.storage.lobbyCode() ?? '';
    }
    return null;
  }

  private syncLobby(): void {
    const wanted = this.lobbyWanted();
    if (wanted === null || !this.token) return this.closeLobby();
    if (this.connection && (wanted === this.connectedTo || this.connectedTo === '')) return;
    this.closeLobby();
    this.connectedTo = wanted;
    this.set({ lobby: { code: wanted, view: null, connection: 'connecting', lostHow: null, refused: null, said: null, result: null, unsent: false, nameLeftOut: null } });
    const id = {};
    this.connectionId = id;
    const mine = () => this.connectionId === id;
    this.connection = this.deps.connectLobby(
      { token: this.token, tab: this.deps.tab },
      {
        onView: (view) => {
          if (!mine()) return;
          const before = this.state.lobby?.view ?? null;
          const said = this.state.config ? lobbyChanges(this.state.config, before, view).join(' ') : '';
          const nameLeftOut = before ? null : this.leftOutName(view);
          this.connectedTo = view.code;
          this.setLobby({ view, code: view.code, ...(said ? { said } : {}), ...(view.state !== 'open' ? { refused: null } : {}), ...(nameLeftOut ? { nameLeftOut } : {}) });
        },
        onStarted: (started) => {
          if (!mine()) return;
          // Sent again on every attach while seated: only a game not on screen yet is starting.
          const shown = this.state.screen;
          const already = shown.name === 'place' && shown.place.at === 'game' && shown.place.game.gameId === started.game.gameId;
          if (!already) {
            this.deps.onGameStarting?.();
            this.set({ starting: started.game.gameId });
          }
          this.setLobby({ refused: null });
          this.apply({ at: 'game', mode: 'friends', ...started }, { name: 'main' });
        },
        onStartRefused: ({ message }) => {
          if (mine()) this.setLobby({ refused: message });
        },
        onResult: (result) => {
          if (mine()) this.setLobby({ result });
        },
        onClosed: ({ why, message }) => {
          if (!mine()) return;
          const code = this.state.lobby?.view?.code ?? this.connectedTo ?? '';
          if (code) this.deps.storage.saveClosedWords(code, message);
          const screen = this.state.screen;
          this.closeLobby();
          // In a game, the game goes on; once it is over, the first page says the lobby closed.
          if (screen.name === 'place' && screen.place.at === 'game') {
            this.lobbyGoneFor = screen.place.game.gameId;
            return;
          }
          this.apply(why === 'removed' ? { at: 'home', removed: { code, why: 'by_creator' } } : { at: 'home', closed: { code, why } }, { name: 'main' });
          void this.refresh({ name: 'main' });
        },
        onConnection: (state, how) => {
          if (mine()) this.setLobby({ connection: state, lostHow: state === 'lost' ? (how ?? 'dropped') : null });
        },
        onRefused: () => {
          if (mine()) void this.refresh();
        },
        onTakenOver: () => {
          if (mine()) this.showOtherTab();
        },
      },
    );
  }

  /** The lobby's first view after a join with a name: the name is not on this member's place when the lobby left it out. */
  private leftOutName(view: LobbyView): LobbyState['nameLeftOut'] {
    if (!this.sentName || this.sentName.code !== view.code) return null;
    const sent = this.sentName.name;
    this.sentName = null;
    const me = view.places.find((p) => p.seat === view.you);
    if (me?.kind !== 'person' || me.name !== null) return null;
    const others = view.places.flatMap((p) => (p.kind === 'person' && p.seat !== view.you ? [p.name] : []));
    return { name: sent, problem: nameClash(sent, others) ?? NAME_TAKEN };
  }

  private closeLobby(): void {
    this.connection?.close();
    this.connection = null;
    this.connectionId = null;
    this.connectedTo = null;
    if (this.state.lobby) this.set({ lobby: null });
  }

  private setLobby(change: Partial<LobbyState>): void {
    if (!this.state.lobby) return;
    this.set({ lobby: { ...this.state.lobby, ...change } });
  }

  /** Runs a call until it gets an answer, waiting longer between tries while the server is out of reach. */
  private async retrying<T>(call: () => Promise<ApiResult<T>>, waitWhenBusy = true): Promise<Exclude<ApiResult<T>, { kind: 'network' }>> {
    for (let attempt = 1; ; attempt++) {
      const result = await call();
      const unreachable = !result.ok && result.kind === 'network';
      const busy = waitWhenBusy && !result.ok && result.kind === 'api' && result.error.error === 'too_many_requests';
      if ((!unreachable && !busy) || this.disposed) {
        if (this.state.reconnecting) this.set({ reconnecting: null });
        if (!result.ok && result.kind === 'network') return { ok: false, kind: 'api', status: 0, error: { error: 'server', message: ERROR_MESSAGES.server } };
        return result as Exclude<ApiResult<T>, { kind: 'network' }>;
      }
      const wait = backoff(attempt);
      if (unreachable) this.set({ reconnecting: { attempt, nextTryAt: this.deps.now() + wait } });
      await this.waker.sleep(wait);
    }
  }

  private set(change: Partial<PlayState>): void {
    if (this.disposed) return;
    const screenChanged = change.screen !== undefined && change.screen !== this.state.screen;
    this.state = { ...this.state, ...(screenChanged && change.notice === undefined ? { notice: null } : {}), ...change };
    for (const listener of this.listeners) listener();
  }
}

/** Which views go with which place. */
export function fits(place: PlayPlace, view: PlayView): boolean {
  switch (place.at) {
    case 'home':
    case 'result':
      if (view.name === 'pages' || view.name === 'practice') return view.for === 'solo';
      if (view.name === 'narrow') return fits(place, view.back);
      return view.name !== 'last';
    case 'lobby':
      if (view.name === 'pages' || view.name === 'practice') return view.for === 'lobby';
      if (view.name === 'narrow') return fits(place, view.back);
      return view.name === 'main' || view.name === 'last' || view.name === 'join';
    case 'game':
      return view.name === 'main';
    case 'other_tab':
      return false;
  }
}

function samePlace(a: Place, b: PlayPlace): boolean {
  if (a.at !== b.at) return false;
  if (a.at === 'lobby' && b.at === 'lobby') return a.code === b.code;
  if (a.at === 'game' && b.at === 'game') return a.game.gameId === b.game.gameId;
  return true;
}

function sameGameTicket(a: GamePlace, b: GamePlace): boolean {
  return a.game.roomId === b.game.roomId && a.game.seat === b.game.seat;
}

function atGame(place: PlayPlace, gameId: string): boolean {
  return place.at === 'game' && place.game.gameId === gameId;
}

/** After a friends' game, its result shows before the lobby. */
function afterGame(result: Exclude<ApiResult<PlayAnswer>, { kind: 'network' }>, gameId: string): PlayView {
  return result.ok && result.value.place.at === 'lobby' ? { name: 'last', gameId } : { name: 'main' };
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
