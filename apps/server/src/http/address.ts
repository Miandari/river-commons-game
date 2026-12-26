// Who sent a request, for the limits: the address the server sees after the trusted proxies, as
// Express works it out for req.ip, and the key a limit counts it under.
import type { IncomingMessage } from 'node:http';
import { isIPv6 } from 'node:net';

/** Express's compiled `trust proxy` setting: whether the hop at `index` (0 is the socket) is a trusted proxy. */
export type TrustProxy = (address: string, index: number) => boolean;

/**
 * The client's address: the socket's, then each X-Forwarded-For hop from the nearest, until one
 * is not a trusted proxy. The same as Express's req.ip (proxy-addr), for requests Express does
 * not see (the matchmaking routes).
 */
export function clientAddress(req: IncomingMessage, trust: TrustProxy): string {
  const header = req.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop !== '')
    .reverse();
  const hops = [req.socket.remoteAddress ?? '', ...forwarded];
  for (let i = 0; i < hops.length - 1; i++) if (!trust(hops[i]!, i)) return hops[i]!;
  return hops[hops.length - 1]!;
}

/**
 * What a per-address limit counts a request under. An IPv6 address counts by its /64, the block
 * one home or office usually gets, so rotating through it does not escape a limit; an IPv4 one
 * (also written as ::ffff:a.b.c.d) as itself.
 */
export function addressKey(address: string | undefined): string {
  if (!address) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!isIPv6(address)) return address;
  return `${expandIPv6(address).slice(0, 4).join(':')}::/64`;
}

/**
 * A wider key for an IPv6 address: its /56, the block a provider often gives one customer (an
 * IPv4 address stays itself). The play site counts wrong codes by this too, so stepping through
 * the /64s of one customer does not escape the limit.
 */
export function addressKey56(address: string | undefined): string {
  const key = addressKey(address);
  if (!key.endsWith('::/64')) return key;
  const groups = expandIPv6(address!);
  const fourth = (parseInt(groups[3] ?? '0', 16) & 0xff00).toString(16);
  return `${groups.slice(0, 3).join(':')}:${fourth}::/56`;
}

function expandIPv6(address: string): string[] {
  const [head = '', tail] = address.split('%')[0]!.split('::') as [string, string | undefined];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  // An embedded IPv4 tail (::ffff:1.2.3.4 is handled above; others are rare) fills two groups.
  const groups = (parts: string[]) => parts.flatMap((p) => (p.includes('.') ? ['0', '0'] : [p]));
  const l = groups(left);
  const r = groups(right);
  const fill = tail === undefined ? [] : Array.from({ length: 8 - l.length - r.length }, () => '0');
  return [...l, ...fill, ...r].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}
