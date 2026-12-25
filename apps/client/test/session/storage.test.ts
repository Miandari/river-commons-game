// What the browser keeps: the token per study, this tab's id, drafts and shown times per step.
import { describe, expect, it } from 'vitest';
import { routeFor } from '../../src/app/route.js';
import { clearStep, clearToken, firstShown, loadDraft, loadToken, saveDraft, saveToken, startDrafts, tabId } from '../../src/session/storage.js';

describe('storage', () => {
  it('keeps one token per study', () => {
    saveToken('a', 't1');
    saveToken('b', 't2');
    expect(loadToken('a')).toBe('t1');
    clearToken('a');
    expect(loadToken('a')).toBeNull();
    expect(loadToken('b')).toBe('t2');
  });

  it('makes a tab id once per tab, kept in session storage', () => {
    const id = tabId();
    expect(id).toMatch(/^[0-9a-f-]{32,36}$/);
    expect(tabId()).toBe(id);
    expect(sessionStorage.getItem('river:tab')).toBe(id);
  });

  it('records when a step was first shown, and keeps that time', () => {
    expect(firstShown('s', 'pre', 100)).toBe(100);
    expect(firstShown('s', 'pre', 200)).toBe(100);
  });

  it('clears a step’s drafts and times, with all its parts, and nothing else', () => {
    saveDraft('s', 'quiz:0', { a: 1 });
    saveDraft('s', 'quiz:1', { a: 2 });
    saveDraft('s', 'pre', { b: 1 });
    saveDraft('other', 'quiz:0', { c: 1 });
    firstShown('s', 'quiz:1', 5);
    clearStep('s', 'quiz');
    expect(loadDraft('s', 'quiz:0')).toBeNull();
    expect(loadDraft('s', 'quiz:1')).toBeNull();
    expect(firstShown('s', 'quiz:1', 9)).toBe(9);
    expect(loadDraft('s', 'pre')).toEqual({ b: 1 });
    expect(loadDraft('other', 'quiz:0')).toEqual({ c: 1 });
  });
});

describe('drafts on a shared computer', () => {
  it('removes the drafts another session left when a new session starts in this browser', () => {
    startDrafts('s-before', 'local');
    saveDraft('s-before', 'post', { strategy: 'what the last person typed' });
    saveDraft('s-before', 'quiz:0', { a: 1 });
    startDrafts('s-next', 'local');
    expect(loadDraft('s-before', 'post')).toBeNull();
    expect(loadDraft('s-before', 'quiz:0')).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('river:draft:'))).toEqual([]);
  });

  it('keeps the session’s own drafts when the same session starts again (a refresh)', () => {
    startDrafts('s-same', 'local');
    saveDraft('s-same', 'pre', { age: '34' });
    startDrafts('s-same', 'local');
    expect(loadDraft('s-same', 'pre')).toEqual({ age: '34' });
  });

  it('keeps a lab study’s drafts in session storage, which goes with the tab', () => {
    startDrafts('s-lab', 'session');
    saveDraft('s-lab', 'post', { strategy: 'typed in the lab' });
    expect(Object.keys(localStorage).filter((k) => k.startsWith('river:draft:'))).toEqual([]);
    expect(sessionStorage.getItem('river:draft:s-lab:post')).toBe(JSON.stringify({ strategy: 'typed in the lab' }));
    expect(loadDraft('s-lab', 'post')).toEqual({ strategy: 'typed in the lab' });
    clearStep('s-lab', 'post');
    expect(sessionStorage.getItem('river:draft:s-lab:post')).toBeNull();
  });

  it('removes another session’s drafts from session storage too', () => {
    startDrafts('s-lab-1', 'session');
    saveDraft('s-lab-1', 'pre', { age: '20' });
    startDrafts('s-lab-2', 'session');
    expect(sessionStorage.getItem('river:draft:s-lab-1:pre')).toBeNull();
  });
});

describe('routes', () => {
  it('sends study links, admin pages and everything else to their place', () => {
    expect(routeFor('/s/pilot-prolific')).toEqual({ kind: 'study', studyId: 'pilot-prolific' });
    expect(routeFor('/s/pilot%20one/')).toEqual({ kind: 'study', studyId: 'pilot one' });
    expect(routeFor('/admin')).toEqual({ kind: 'admin' });
    expect(routeFor('/admin/games/3')).toEqual({ kind: 'admin' });
    expect(routeFor('/administrator')).toEqual({ kind: 'landing' });
    expect(routeFor('/')).toEqual({ kind: 'landing' });
    expect(routeFor('/s/')).toEqual({ kind: 'landing' });
    expect(routeFor('/s/a/b')).toEqual({ kind: 'landing' });
    expect(routeFor('/s/%E0%A4%A')).toEqual({ kind: 'landing' });
  });
});
