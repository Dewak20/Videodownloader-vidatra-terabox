import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedUrlError';
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + (parseInt(part, 10) & 255), 0) >>> 0;
}

const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isBlockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedV4(ip);
  if (family === 6) {
    const v6 = ip.toLowerCase();
    const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedV4(mapped[1]);
    return (
      v6 === '::' ||
      v6 === '::1' ||
      v6.startsWith('fc') ||
      v6.startsWith('fd') ||
      v6.startsWith('fe8') ||
      v6.startsWith('fe9') ||
      v6.startsWith('fea') ||
      v6.startsWith('feb') ||
      v6.startsWith('ff')
    );
  }
  return true;
}

// Hosts already verified as public, so every HLS segment does not pay for a
// fresh DNS lookup (a video can have hundreds of segments on the same CDN host).
const verifiedHosts = new Map<string, number>();
const VERIFIED_HOST_TTL_MS = 5 * 60_000;

/**
 * Only allow http(s) URLs that resolve to public internet addresses, so the
 * proxy cannot be pointed at localhost, the LAN or cloud metadata endpoints.
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError('Invalid URL');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedUrlError('Only http and https URLs are allowed');
  }
  if (url.username || url.password) {
    throw new BlockedUrlError('URLs with credentials are not allowed');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new BlockedUrlError('Local hosts are not allowed');
  }

  const cachedUntil = verifiedHosts.get(host);
  if (cachedUntil && cachedUntil > Date.now()) {
    return url;
  }

  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);

  if (addresses.length === 0) {
    throw new BlockedUrlError(`Could not resolve host ${host}`);
  }
  if (addresses.some(isBlockedIp)) {
    throw new BlockedUrlError('Private or reserved network addresses are not allowed');
  }

  if (verifiedHosts.size > 500) verifiedHosts.clear();
  verifiedHosts.set(host, Date.now() + VERIFIED_HOST_TTL_MS);
  return url;
}

/**
 * fetch() that validates the target and every redirect hop with assertPublicUrl.
 */
export async function safeFetch(
  raw: string,
  init: RequestInit = {},
  maxRedirects = 5
): Promise<Response> {
  let current = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(current);
    const res = await fetch(current, { ...init, redirect: 'manual' });

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      current = new URL(location, current).href;
      continue;
    }
    return res;
  }
  throw new BlockedUrlError('Too many redirects');
}
