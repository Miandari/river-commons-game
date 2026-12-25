// What a player is told when a key press reaches someone (the punishment rule), in plain words that
// follow punishment.reveal: the player it reached learns who pressed (or only that someone did),
// the presser what it did and what it cost, and with reveal everyone the others who pressed near
// whom. Pure: unit-tested. The words never name the rule itself.
import type { Settings } from '@river/engine';
import { useCallback, useEffect, useRef, useState } from 'react';
import { keyName } from '../input.js';
import { points } from './model.js';

/** How long the quiet line says it (a freeze keeps it while it lasts). */
export const NOTICE_MS = 3000;
/** How long the change beside "Your points" floats. */
export const POINTS_CHANGE_MS = 1200;

export interface PunishNotice {
  /** reached: the press reached this player; pressed: this player pressed; saw: another pair, with reveal everyone. */
  role: 'reached' | 'pressed' | 'saw';
  /** What is said first: "A pressed the space bar." (reached), or everything (pressed, saw). */
  lead: string;
  /** reached: what it took from this player ("3 points", "3 points and 5 health"), or ''. */
  lost: string;
  /** Seconds this player cannot move because of it (reached), or 0. */
  freezeSeconds: number;
  /** This player's points change with it (a negative number), or 0. */
  pointsChange: number;
}

/** The parts of a punish effect message this needs (an FxEvent, or an engine event in the browser's own games). */
export interface PunishEvent {
  event: string;
  seat: number | null;
  extra: Record<string, unknown> | null;
}

interface Amounts {
  points: number;
  health: number;
  freezeSeconds: number;
}

/** What this seat is told about a punish event it was sent, or null when it says nothing to it. */
export function punishNotice(event: PunishEvent, seat: number, settings: Settings, letterOf: (seat: number) => string): PunishNotice | null {
  if (event.event !== 'punish') return null;
  const target = event.extra?.['target'];
  if (typeof target !== 'number') return null;
  const key = keyName(settings.punishment.key);
  const effect = amounts(event.extra?.['effect'], settings.punishment.effect);
  const cost = amounts(event.extra?.['cost'], settings.punishment.cost);
  // Who pressed is known only when the server sent the presser (punishment.reveal).
  const by = event.seat;

  if (target === seat) {
    const who = by === null ? 'Someone' : letterOf(by);
    return { role: 'reached', lead: `${who} pressed ${key}.`, lost: losses(effect), freezeSeconds: effect.freezeSeconds, pointsChange: -effect.points };
  }
  if (by === seat) {
    const other = letterOf(target);
    const lost = losses(effect);
    const reached =
      lost && effect.freezeSeconds > 0
        ? `${other} lost ${lost} and cannot move for ${seconds(effect.freezeSeconds)}.`
        : lost
          ? `${other} lost ${lost}.`
          : effect.freezeSeconds > 0
            ? `${other} cannot move for ${seconds(effect.freezeSeconds)}.`
            : `It reached ${other}.`;
    const paid = losses(cost);
    return { role: 'pressed', lead: `You pressed ${key}. ${reached}${paid ? ` It cost you ${paid}.` : ''}`, lost: '', freezeSeconds: 0, pointsChange: -cost.points };
  }
  if (by === null) return null;
  return { role: 'saw', lead: `${letterOf(by)} pressed ${key} near ${letterOf(target)}.`, lost: '', freezeSeconds: 0, pointsChange: 0 };
}

/**
 * The quiet line for a notice. A freeze is said with its seconds as they are now (`frozenSeconds`,
 * the HUD's count; once it is over the line no longer mentions it) or, for the live region that
 * reads the line once (`null`), as they were at the press.
 */
export function noticeWords(notice: PunishNotice, frozenSeconds: number | null): string {
  const { lead, lost } = notice;
  if (notice.role !== 'reached') return lead;
  const left = frozenSeconds === null ? notice.freezeSeconds : frozenSeconds;
  const freeze = notice.freezeSeconds > 0 && left > 0 ? `cannot move for ${seconds(left)}` : '';
  if (lost && freeze) return `${lead} You lost ${lost} and ${freeze}.`;
  if (lost) return `${lead} You lost ${lost}.`;
  if (freeze) return `${lead} You ${freeze}.`;
  return notice.freezeSeconds > 0 ? lead : `${lead} It reached you.`;
}

/** Whether the line still says the notice: until NOTICE_MS is over, and while the freeze it brought lasts. */
export function noticeShown(notice: PunishNotice, expired: boolean, frozenSeconds: number): boolean {
  return !expired || (notice.role === 'reached' && notice.freezeSeconds > 0 && frozenSeconds > 0);
}

/** Whether a new notice takes the place of the one shown: the player's own news is not pushed aside by others'. */
export function replaces(next: PunishNotice, shown: PunishNotice | null): boolean {
  return !shown || next.role !== 'saw' || shown.role === 'saw';
}

function amounts(sent: unknown, fallback: Partial<Amounts>): Amounts {
  const from = (sent && typeof sent === 'object' ? sent : fallback) as Partial<Amounts>;
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return { points: number(from.points), health: number(from.health), freezeSeconds: number(from.freezeSeconds) };
}

/** "3 points", "5 health", "3 points and 5 health", or '' for none. */
function losses(a: Amounts): string {
  const parts = [a.points > 0 ? points(a.points) : null, a.health > 0 ? `${a.health} health` : null].filter(Boolean);
  return parts.join(' and ');
}

function seconds(n: number): string {
  return `${n} ${n === 1 ? 'second' : 'seconds'}`;
}

export interface PointsChange {
  /** A negative number of points. */
  amount: number;
  /** New for each change, so the same amount twice floats twice. */
  id: number;
}

/**
 * The notice the game screen shows now, the points change beside "Your points", and `tell` for
 * each new notice. `frozenSeconds` is the HUD's count, which keeps a freeze's line up while it lasts.
 */
export function usePunishNotices(frozenSeconds: number): { notice: PunishNotice | null; pointsChange: PointsChange | null; tell(notice: PunishNotice): void } {
  const [held, setHeld] = useState<{ notice: PunishNotice; id: number; expired: boolean } | null>(null);
  const [pointsChange, setPointsChange] = useState<PointsChange | null>(null);
  const count = useRef(0);
  const notice = held && noticeShown(held.notice, held.expired, frozenSeconds) ? held.notice : null;
  const shown = useRef(notice);
  shown.current = notice;

  const tell = useCallback((next: PunishNotice) => {
    const id = ++count.current;
    if (replaces(next, shown.current)) {
      // Said at once, before the next render, so a second notice in the same message sees it.
      shown.current = next;
      setHeld({ notice: next, id, expired: false });
    }
    if (next.pointsChange !== 0) setPointsChange({ amount: next.pointsChange, id });
  }, []);

  useEffect(() => {
    if (!held || held.expired) return;
    const timer = setTimeout(() => setHeld((h) => (h && h.id === held.id ? { ...h, expired: true } : h)), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [held]);

  useEffect(() => {
    if (!pointsChange) return;
    const timer = setTimeout(() => setPointsChange((c) => (c?.id === pointsChange.id ? null : c)), POINTS_CHANGE_MS);
    return () => clearTimeout(timer);
  }, [pointsChange]);

  return { notice, pointsChange, tell };
}
