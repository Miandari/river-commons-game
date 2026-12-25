// Security headers on every response. The Content-Security-Policy lets a page load scripts,
// styles, fonts and images only from this server, and connect only to it (HTTP and WebSocket).
import type { RequestHandler } from 'express';

/** Colyseus sets these on every response; only its own matchmaking routes need them. */
const CORS_HEADERS = [
  'Access-Control-Allow-Origin',
  'Access-Control-Allow-Credentials',
  'Access-Control-Allow-Headers',
  'Access-Control-Allow-Methods',
  'Access-Control-Max-Age',
];

const HOST = /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

export function contentSecurityPolicy(host: string | null): string {
  const sockets = host && HOST.test(host) ? ` ws://${host} wss://${host}` : '';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    // Canvas snapshots and textures made in the page are data: or blob: addresses, never other sites.
    "img-src 'self' data: blob:",
    `connect-src 'self'${sockets}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders(publicUrl: string | null): RequestHandler {
  const fixedHost = publicUrl ? new URL(publicUrl).host : null;
  const https = publicUrl?.startsWith('https://') ?? false;
  return (req, res, next) => {
    for (const header of CORS_HEADERS) res.removeHeader(header);
    res.setHeader('Content-Security-Policy', contentSecurityPolicy(fixedHost ?? req.get('host') ?? null));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    // Study links carry participant ids; never pass them on to another site.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}
