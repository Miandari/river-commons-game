// One study and condition's queue (SPEC 9 "Waiting"): who is waiting, in arrival order, the ready
// checks, and the wait limit with the study's shortfall policy. Plain logic on the time it is
// given: the QueueService feeds it connections, messages and the clock, and carries out what it
// asks for (ending sessions, starting games, logging).
import type { BotConfig, Settings } from '@river/engine';
import { fewestPeople, peopleSeats, type GameTicket, type NoGroupReason, type QueueNotice, type QueueServerMessage, type QueueServerMessages, type QueueStatus, type ReadyCheck, type Study } from '@river/shared';
import type { LiveQueue } from '../../live.js';
import type { Logger } from '../../log.js';
import { DROPPED_AFTER_AWAY_SECONDS } from '../../sessions/service.js';
import { planGroup, type GamePlan } from '../plan.js';

/** How often each waiting browser gets its status. */
export const STATUS_EVERY_MS = 1000;

/**
 * A participant past the wait limit whose browser is closed is let go once it has been closed
 * this long, so that a refresh at the wrong moment does not end the session.
 */
export const ABSENT_GRACE_MS = DROPPED_AFTER_AWAY_SECONDS * 1000;

/** A connection to one waiting browser. */
export interface QueueLink {
  readonly tab: string;
  send<K extends QueueServerMessage>(type: K, payload: QueueServerMessages[K]): void;
  /**
   * Closes the connection with code 4000. With a notice (another tab took over, or a newer
   * connection replaced this one), the browser is told first, so it does not join again.
   */
  close(notice?: QueueNotice): void;
}

/** Why a member was let go, as logged (connections kind released, detail.why). */
type ReleaseWhy = 'left' | 'wait_limit' | 'wait_limit_away' | 'wait_limit_closed' | 'missed_after_wait_limit';

export interface QueueEffects {
  /** Ends the session with outcome no_group, and why. */
  release(sessionId: string, reason: NoGroupReason): void;
  /** Starts a game for the plan; resolves with each person's ticket by session id. */
  launch(plan: GamePlan): Promise<ReadonlyMap<string, GameTicket>>;
  /** Writes a row to the connections table (place queue). */
  record(sessionId: string, kind: string, detail?: Record<string, unknown>): void;
  log: Logger;
  /** For seat order; crypto's randomInt by default. */
  pick?: (max: number) => number;
}

export interface QueueRules {
  studyId: string;
  conditionId: string;
  settings: Settings;
  /** People in a full game: the seats the condition does not give to bots. */
  needed: number;
  /** The fewest people start_smaller may start with (group.min counts the condition's bots). */
  fewest: number;
  maxWaitMs: number;
  readyMs: number;
  onShortfall: Study['waiting']['onShortfall'];
  fillBot: BotConfig;
}

export function queueRules(studyId: string, conditionId: string, study: Study, settings: Settings): QueueRules {
  return {
    studyId,
    conditionId,
    settings,
    needed: peopleSeats(settings).length,
    fewest: fewestPeople(settings),
    maxWaitMs: study.waiting.maxWaitSeconds * 1000,
    readyMs: study.waiting.readySeconds * 1000,
    onShortfall: study.waiting.onShortfall,
    fillBot: study.waiting.fillBot,
  };
}

/** waiting: can be picked; checking: in a ready check; away: missed one; launching: their game is being made. */
type MemberState = 'waiting' | 'checking' | 'away' | 'launching';

interface Member {
  sessionId: string;
  /** From the session: the queue's order and the start of the wait. */
  arrivedAt: number;
  state: MemberState;
  link: QueueLink | null;
  /** When the browser's connection closed (or when the member was found without one). */
  absentSince: number | null;
}

interface Check {
  members: string[];
  confirmed: Set<string>;
  startedAt: number;
  endsAt: number;
  /** Confirmations needed to start: everyone in a full check, fewer when the wait ran out. */
  required: number;
  /** Started because the wait ran out (start_smaller, fill_bots): fill empty seats with bots if fill_bots. */
  shortfall: boolean;
  secondsShown: number;
}

export class Queue {
  private readonly members = new Map<string, Member>();
  private readonly checks = new Set<Check>();
  private forming = true;
  private nextStatusAt = 0;

  constructor(
    readonly rules: QueueRules,
    private readonly effects: QueueEffects,
  ) {
    // Validation refuses such a condition; a queue for one could never seat anybody.
    if (!(rules.needed >= 1)) throw new Error(`Every seat of ${rules.studyId} / ${rules.conditionId} is a computer player, so nobody can join it.`);
  }

  get size(): number {
    return this.members.size;
  }

  /** Whether the queue has nothing left to do (no members, no checks). */
  get idle(): boolean {
    return this.members.size === 0 && this.checks.size === 0;
  }

  has(sessionId: string): boolean {
    return this.members.has(sessionId);
  }

  /** Sessions waiting in this queue, except those whose game is being made. */
  settled(): string[] {
    return [...this.members.values()].filter((m) => m.state !== 'launching').map((m) => m.sessionId);
  }

  /** A session at the waiting step with no browser connected (found in the database). */
  track(sessionId: string, arrivedAt: number, now: number): void {
    if (this.members.has(sessionId)) return;
    this.members.set(sessionId, { sessionId, arrivedAt, state: 'waiting', link: null, absentSince: now });
  }

  /** A browser connected (or reconnected) for this session. A connection it replaces is closed. */
  connect(sessionId: string, arrivedAt: number, link: QueueLink, now: number): void {
    let member = this.members.get(sessionId);
    if (!member) {
      member = { sessionId, arrivedAt, state: 'waiting', link: null, absentSince: null };
      this.members.set(sessionId, member);
    }
    if (member.link && member.link !== link) member.link.close({ kind: 'taken_over' });
    member.link = link;
    member.absentSince = null;
    this.sendStatus(member, now);
    const check = this.checkOf(sessionId);
    if (check) link.send('ready_check', this.readyCheck(check, sessionId, now));
    else if (member.state === 'away') link.send('missed', {});
    this.nextStatusAt = now;
  }

  /** The connection closed (dropped, left, or replaced). The member keeps its place for now. */
  disconnect(sessionId: string, link: QueueLink, now: number): void {
    const member = this.members.get(sessionId);
    if (!member || member.link !== link) return;
    member.link = null;
    member.absentSince = now;
    this.nextStatusAt = now;
  }

  /** Closes the connection of `tab`, which another tab of the same session has replaced. */
  takeOver(sessionId: string, previousTab: string, now: number): void {
    const member = this.members.get(sessionId);
    if (!member?.link || member.link.tab !== previousTab) return;
    const link = member.link;
    this.disconnect(sessionId, link, now);
    this.effects.record(sessionId, 'takeover', { tab: previousTab });
    link.close({ kind: 'taken_over' });
  }

  /** A message from the browser: ready, leave or back. */
  message(sessionId: string, link: QueueLink, type: 'ready' | 'leave' | 'back', now: number): void {
    const member = this.members.get(sessionId);
    if (!member || member.link !== link) return;
    switch (type) {
      case 'ready':
        return this.confirm(member, now);
      case 'leave':
        return this.leave(member, now);
      case 'back':
        if (member.state !== 'away') return;
        member.state = 'waiting';
        this.effects.record(sessionId, 'back');
        this.sendStatus(member, now);
        this.nextStatusAt = now;
    }
  }

  /**
   * The session is no longer at the waiting step (it moved on elsewhere): forget it, and let
   * `tell` say so to its browser if one is connected.
   */
  forget(sessionId: string, tell: (link: QueueLink) => void): void {
    const member = this.members.get(sessionId);
    if (!member || member.state === 'launching') return;
    this.members.delete(sessionId);
    this.leaveCheck(sessionId);
    if (member.link) tell(member.link);
  }

  /** At shutdown: no new groups. Ready checks under way end without a game. */
  stopForming(now: number): void {
    this.forming = false;
    for (const check of [...this.checks]) this.cancelCheck(check, now);
  }

  /** Moves the queue on to `now`: wait limits, ready checks, new groups, statuses. */
  update(now: number): void {
    this.expire(now);
    for (const check of [...this.checks]) if (now >= check.endsAt) this.resolveCheck(check, now);
    if (this.forming) {
      this.formGroups(now);
      this.applyShortfall(now);
    }
    for (const check of this.checks) this.sendCheckIfChanged(check, now);
    if (now >= this.nextStatusAt) {
      for (const member of this.members.values()) this.sendStatus(member, now);
      this.nextStatusAt = now + STATUS_EVERY_MS;
    }
  }

  /** What the admin pages show. */
  snapshot(now: number): LiveQueue {
    const first = [...this.checks].sort((a, b) => a.startedAt - b.startedAt)[0];
    return {
      studyId: this.rules.studyId,
      conditionId: this.rules.conditionId,
      members: this.ordered().map((m) => ({
        sessionId: m.sessionId,
        arrivedAt: m.arrivedAt,
        state: shownState(m.state),
        connected: m.link !== null,
        confirmed: this.checkOf(m.sessionId)?.confirmed.has(m.sessionId) ?? false,
      })),
      readyCheck: first ? { startedAt: first.startedAt, endsAt: first.endsAt } : null,
      maxWaitSeconds: this.rules.maxWaitMs / 1000,
      onShortfall: this.rules.onShortfall,
      updatedAt: now,
    };
  }

  // ---------------------------------------------------------------- the rules

  /** Lets go of members past the wait limit who are not there to play: away, or closed for a while. */
  private expire(now: number): void {
    for (const member of [...this.members.values()]) {
      if (!this.pastLimit(member, now) || member.state === 'checking' || member.state === 'launching') continue;
      const absentTooLong = member.link === null && now - (member.absentSince ?? now) >= ABSENT_GRACE_MS;
      if (absentTooLong || member.state === 'away') this.release(member, now, member.link ? 'wait_limit_away' : 'wait_limit_closed');
    }
  }

  /** Full groups first: everyone present and free, in arrival order. */
  private formGroups(now: number): void {
    // Never loop on a group that needs nobody (the constructor refuses one; this is the backstop).
    if (!(this.rules.needed >= 1)) return;
    let free = this.free();
    while (free.length >= this.rules.needed) {
      const group = free.slice(0, this.rules.needed);
      this.startCheck(group, group.length, false, now);
      free = free.slice(this.rules.needed);
    }
  }

  /** When the longest-waiting free member reaches the wait limit, the study's policy applies. */
  private applyShortfall(now: number): void {
    const free = this.free();
    const longest = free[0];
    if (!longest || !this.pastLimit(longest, now)) return;
    const { onShortfall, fewest } = this.rules;
    if (onShortfall === 'fill_bots') return this.startCheck(free, 1, true, now);
    if (onShortfall === 'start_smaller' && free.length >= fewest) return this.startCheck(free, fewest, true, now);
    for (const member of free) if (this.pastLimit(member, now)) this.release(member, now, 'wait_limit');
  }

  private startCheck(group: readonly Member[], required: number, shortfall: boolean, now: number): void {
    const check: Check = {
      members: group.map((m) => m.sessionId),
      confirmed: new Set(),
      startedAt: now,
      endsAt: now + this.rules.readyMs,
      required,
      shortfall,
      secondsShown: Math.ceil(this.rules.readyMs / 1000),
    };
    this.checks.add(check);
    for (const member of group) {
      member.state = 'checking';
      this.effects.record(member.sessionId, 'ready_check', { players: group.length, shortfall });
      member.link?.send('ready_check', this.readyCheck(check, member.sessionId, now));
    }
    this.nextStatusAt = now;
  }

  private confirm(member: Member, now: number): void {
    const check = this.checkOf(member.sessionId);
    if (!check || check.confirmed.has(member.sessionId)) return;
    check.confirmed.add(member.sessionId);
    this.effects.record(member.sessionId, 'ready');
    if (check.confirmed.size === check.members.length) {
      this.checks.delete(check);
      this.launch(check, check.members, now);
      return;
    }
    this.sendCheck(check, now);
  }

  /** The check's time is up: start with those who confirmed if there are enough, else back to the queue. */
  private resolveCheck(check: Check, now: number): void {
    this.checks.delete(check);
    const confirmed = check.members.filter((id) => check.confirmed.has(id));
    const starts = this.forming && confirmed.length >= check.required;
    if (starts) this.launch(check, confirmed, now);
    for (const id of check.members) {
      const member = this.members.get(id);
      if (!member || member.state !== 'checking') continue;
      if (check.confirmed.has(id)) {
        member.state = 'waiting';
      } else if (this.pastLimit(member, now)) {
        this.release(member, now, 'missed_after_wait_limit');
      } else {
        member.state = 'away';
        this.effects.record(id, 'missed');
        member.link?.send('missed', {});
      }
    }
    this.nextStatusAt = now;
  }

  /** Someone in the check left: it goes on if it can still start, else everyone goes back to waiting. */
  private leaveCheck(sessionId: string): void {
    const check = this.checkOf(sessionId);
    if (!check) return;
    check.members = check.members.filter((id) => id !== sessionId);
    check.confirmed.delete(sessionId);
    if (check.members.length < check.required) {
      this.cancelCheck(check, null);
    } else if (check.members.length > 0 && check.confirmed.size === check.members.length) {
      this.checks.delete(check);
      this.launch(check, check.members, null);
    }
  }

  private cancelCheck(check: Check, now: number | null): void {
    this.checks.delete(check);
    for (const id of check.members) {
      const member = this.members.get(id);
      if (member?.state === 'checking') member.state = 'waiting';
    }
    if (now !== null) this.nextStatusAt = now;
  }

  private leave(member: Member, now: number): void {
    if (member.state === 'launching') return;
    this.effects.record(member.sessionId, 'leave', { waitedSeconds: this.waited(member, now) });
    this.release(member, now, 'left');
  }

  /** Ends the member's session with outcome no_group and tells the browser. */
  private release(member: Member, now: number, why: ReleaseWhy): void {
    this.members.delete(member.sessionId);
    this.leaveCheck(member.sessionId);
    this.nextStatusAt = now;
    try {
      this.effects.release(member.sessionId, why === 'left' ? 'left' : 'timed_out');
    } catch (error) {
      this.effects.log.error(`Ending session ${member.sessionId} in the queue failed`, error);
      return;
    }
    this.effects.record(member.sessionId, 'released', { why, waitedSeconds: this.waited(member, now) });
    member.link?.send('released', { outcome: 'no_group' });
  }

  private launch(check: Check, sessionIds: readonly string[], now: number | null): void {
    const group = sessionIds.map((id) => this.members.get(id)).filter((m): m is Member => m !== undefined);
    for (const member of group) member.state = 'launching';
    const { studyId, conditionId, settings, fillBot, onShortfall } = this.rules;
    const fill = check.shortfall && onShortfall === 'fill_bots' ? fillBot : null;
    let plan: GamePlan;
    try {
      plan = planGroup(studyId, conditionId, settings, group.map((m) => m.sessionId), { fill, ...(this.effects.pick ? { pick: this.effects.pick } : {}) });
    } catch (error) {
      this.launchFailed(group, error);
      return;
    }
    if (now !== null) this.nextStatusAt = now;
    this.effects
      .launch(plan)
      .then(
        (tickets) => this.seated(group, tickets),
        (error: unknown) => this.launchFailed(group, error),
      )
      .catch((error: unknown) => this.effects.log.error(`Seating a group for ${this.rules.studyId} / ${this.rules.conditionId} failed`, error));
  }

  /**
   * The group's game exists and its sessions are at the game step: every member leaves the queue
   * and gets its ticket. Each member on its own, so that a failure for one (a row that cannot be
   * written, a closed socket) never keeps the others from their game or leaves one launching.
   */
  private seated(group: readonly Member[], tickets: ReadonlyMap<string, GameTicket>): void {
    this.nextStatusAt = 0;
    for (const member of group) this.members.delete(member.sessionId);
    for (const member of group) {
      const ticket = tickets.get(member.sessionId);
      if (!ticket) continue;
      this.attempt(`Telling session ${member.sessionId} its seat`, () => member.link?.send('seated', ticket));
      this.attempt(`Logging the seat of session ${member.sessionId}`, () => this.effects.record(member.sessionId, 'seated', { gameId: ticket.gameId, seat: ticket.seat }));
    }
  }

  private attempt(what: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.effects.log.error(`${what} failed`, error);
    }
  }

  private launchFailed(group: readonly Member[], error: unknown): void {
    this.effects.log.error(`A game for ${this.rules.studyId} / ${this.rules.conditionId} could not start; its ${group.length} participant(s) wait on`, error);
    for (const member of group) if (this.members.get(member.sessionId) === member) member.state = 'waiting';
  }

  // ---------------------------------------------------------------- messages

  private sendStatus(member: Member, now: number): void {
    member.link?.send('status', this.status(member, now));
  }

  private status(member: Member, now: number): QueueStatus {
    const { needed, fewest, onShortfall, maxWaitMs } = this.rules;
    return {
      here: [...this.members.values()].filter((m) => m.link !== null && m.state !== 'away').length,
      needed,
      smallest: onShortfall === 'start_smaller' ? fewest : needed,
      waitedSeconds: this.waited(member, now),
      maxWaitSeconds: maxWaitMs / 1000,
      state: shownState(member.state),
    };
  }

  private readyCheck(check: Check, sessionId: string, now: number): ReadyCheck {
    return {
      secondsLeft: Math.max(0, Math.ceil((check.endsAt - now) / 1000)),
      players: check.members.length,
      confirmed: check.confirmed.size,
      youConfirmed: check.confirmed.has(sessionId),
    };
  }

  private sendCheck(check: Check, now: number): void {
    check.secondsShown = Math.max(0, Math.ceil((check.endsAt - now) / 1000));
    for (const id of check.members) this.members.get(id)?.link?.send('ready_check', this.readyCheck(check, id, now));
  }

  private sendCheckIfChanged(check: Check, now: number): void {
    if (Math.max(0, Math.ceil((check.endsAt - now) / 1000)) !== check.secondsShown) this.sendCheck(check, now);
  }

  // ---------------------------------------------------------------- helpers

  private checkOf(sessionId: string): Check | undefined {
    for (const check of this.checks) if (check.members.includes(sessionId)) return check;
    return undefined;
  }

  /** Present members free to be picked, longest-waiting first. */
  private free(): Member[] {
    return this.ordered().filter((m) => m.link !== null && m.state === 'waiting');
  }

  private ordered(): Member[] {
    return [...this.members.values()].sort((a, b) => a.arrivedAt - b.arrivedAt || (a.sessionId < b.sessionId ? -1 : 1));
  }

  private pastLimit(member: Member, now: number): boolean {
    return now - member.arrivedAt >= this.rules.maxWaitMs;
  }

  private waited(member: Member, now: number): number {
    return Math.max(0, Math.floor((now - member.arrivedAt) / 1000));
  }
}

function shownState(state: MemberState): QueueStatus['state'] {
  return state === 'away' ? 'away' : state === 'waiting' ? 'waiting' : 'checking';
}
