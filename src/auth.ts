import type { Identity } from './kinds.ts';

const NAMES: Identity[] = ['claude', 'muse'];
const MIN_TOKEN = 24;

export type TokenTable = Array<{ identity: Identity; digest: Uint8Array }>;

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}

/** TOKENS = "claude:<token>,muse:<token>". Returns null when it is missing or unusable (caller answers 500 server not configured). */
export async function parseTokens(secret: string | undefined): Promise<TokenTable | null> {
  if (!secret) return null;
  const table: TokenTable = [];
  const seenNames = new Set<string>();
  const seenTokens = new Set<string>();
  for (const part of secret.split(',')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const name = part.slice(0, i).trim() as Identity;
    const token = part.slice(i + 1).trim();
    if (!NAMES.includes(name) || token.length < MIN_TOKEN) continue;
    // A repeated identity or a token shared by two identities would let one identity act as the other: refuse the whole secret.
    if (seenNames.has(name) || seenTokens.has(token)) return null;
    seenNames.add(name);
    seenTokens.add(token);
    table.push({ identity: name, digest: await sha256(token) });
  }
  return table.length === NAMES.length ? table : null;
}

/** Identity from "Authorization: Bearer <token>"; every entry is compared (constant time per entry) so timing does not reveal which matched. */
export async function identify(header: string | null, table: TokenTable): Promise<Identity | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  if (!m) return null;
  const d = await sha256(m[1]);
  let found: Identity | null = null;
  for (const e of table) if (equal(e.digest, d)) found = e.identity;
  return found;
}
