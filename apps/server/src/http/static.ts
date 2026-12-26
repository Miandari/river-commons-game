// The built client: files from CLIENT_DIR, and index.html for every page address the browser
// app handles itself (/, /s/<study>, /admin...). On the play site, / and /j/<code> are the play
// pages (play.html, with the play file's name and the link preview tags put in its head, see
// play-page.ts). Vite's hashed files in assets/ never change, so they are cached for a year;
// everything else is checked with the server on each use.
import { readFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import express, { Router, type Response } from 'express';
import { PREVIEW_IMAGE, renderPlayPage, type PlayHead } from './play-page.js';

/** The addresses the browser app draws itself. */
export const PAGE_ROUTES = ['/', '/s/*study', '/admin', '/admin/*page'];
/** On the play site: the play pages, from play.html. */
export const PLAY_ROUTES = ['/', '/j/*code'];
/** On the play site, these stay on index.html (the admin pages; /s/ finds no study there). */
const PLAY_SITE_PAGES = ['/s/*study', '/admin', '/admin/*page'];

const LONG_CACHE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

const NOT_AVAILABLE = 'The game pages are not available right now. Please try again in a few minutes.';

/** The play site's own files: never served by the research host, however they are asked for. */
const PLAY_FILES = ['/play.html', PREVIEW_IMAGE];

/**
 * `playHead`: on the play site, what play.html's head says (the name, the description, the
 * address for the link preview). Without it play.html is served as built.
 */
export function clientFiles(clientDir: string, site: 'research' | 'play' = 'research', playHead?: PlayHead): Router {
  const router = Router();
  // The research host has no play pages: its build holds play.html and the preview picture, but they are not served there.
  if (site === 'research') router.use((req, _res, next) => next(isPlayFile(req.path) ? 'router' : undefined));
  // The play page itself, asked for by its file name, is served with its head filled in too.
  else if (playHead) {
    const served = playPage(clientDir, playHead);
    router.use((req, res, next) => (req.method === 'GET' && isPlayFile(req.path, '/play.html') ? served(req, res) : next()));
  }
  router.use(
    express.static(clientDir, {
      index: false,
      redirect: false,
      setHeaders: (res: Response, path: string) => {
        const file = relative(clientDir, path);
        res.setHeader('Cache-Control', file.startsWith(`assets${sep}`) ? LONG_CACHE : NO_CACHE);
        // The preview picture is shown by other sites (chats, social networks) when a link is shared.
        if (`/${file.split(sep).join('/')}` === PREVIEW_IMAGE) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      },
    }),
  );
  const page = (file: string) => (_req: unknown, res: Response) => {
    res.sendFile(file, { root: clientDir, headers: { 'Cache-Control': NO_CACHE } }, (error) => {
      if (error && !res.headersSent) res.status(503).type('text/plain').send(NOT_AVAILABLE);
    });
  };
  if (site === 'play') {
    router.get(PLAY_ROUTES, playHead ? playPage(clientDir, playHead) : page('play.html'));
    router.get(PLAY_SITE_PAGES, page('index.html'));
  } else {
    router.get(PAGE_ROUTES, page('index.html'));
  }
  return router;
}

/** play.html with its head filled in, read from the build on each request (it is small, and a new build is served at once). */
function playPage(clientDir: string, head: PlayHead) {
  return (_req: unknown, res: Response) => {
    readFile(join(clientDir, 'play.html'), 'utf8').then(
      (html) => {
        res.setHeader('Cache-Control', NO_CACHE);
        res.type('html').send(renderPlayPage(html, head));
      },
      () => {
        if (!res.headersSent) res.status(503).type('text/plain').send(NOT_AVAILABLE);
      },
    );
  };
}

/** Whether a path names one of the play site's own files, however it is spelt (percent-encoded, with dot segments, in another case). */
function isPlayFile(path: string, ...files: string[]): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  const normal = posix.normalize(decoded).toLowerCase();
  return (files.length ? files : PLAY_FILES).includes(normal);
}
