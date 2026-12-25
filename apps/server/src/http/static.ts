// The built client: files from CLIENT_DIR, and index.html for every page address the browser
// app handles itself (/, /s/<study>, /admin...). Vite's hashed files in assets/ never change, so
// they are cached for a year; everything else is checked with the server on each use.
import { relative, sep } from 'node:path';
import express, { Router, type Response } from 'express';

/** The addresses the browser app draws itself. */
export const PAGE_ROUTES = ['/', '/s/*study', '/admin', '/admin/*page'];

const LONG_CACHE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

export function clientFiles(clientDir: string): Router {
  const router = Router();
  router.use(
    express.static(clientDir, {
      index: false,
      redirect: false,
      setHeaders: (res: Response, path: string) => {
        res.setHeader('Cache-Control', relative(clientDir, path).startsWith(`assets${sep}`) ? LONG_CACHE : NO_CACHE);
      },
    }),
  );
  router.get(PAGE_ROUTES, (_req, res) => {
    res.sendFile('index.html', { root: clientDir, headers: { 'Cache-Control': NO_CACHE } }, (error) => {
      if (error && !res.headersSent) {
        res.status(503).type('text/plain').send('The game pages are not available right now. Please try again in a few minutes.');
      }
    });
  });
  return router;
}
