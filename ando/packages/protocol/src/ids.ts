export type IdPrefix = 'ag' | 'ses' | 'trn' | 'req' | 'evt' | 'ctl' | 'sub';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** 80 random bits as 16 Crockford base32 characters. Web Crypto, so it runs in Node 22 and browsers alike. */
export function newId(prefix: IdPrefix): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(10));
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  let out = '';
  for (let i = 15; i >= 0; i--) out += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  return `${prefix}_${out}`;
}

export function isId(value: string, prefix: IdPrefix): boolean {
  return value.startsWith(`${prefix}_`) && /^[0-9a-hjkmnp-tv-z]{16}$/.test(value.slice(prefix.length + 1));
}
