/** Two decimals everywhere, as the spec mockups (`$0.18`, `$12.40`, `$0.00`); a cost that rounds to zero is `<$0.01`. */
export const formatCost = (usd: number): string => (usd > 0 && usd < 0.005 ? '<$0.01' : `$${usd.toFixed(2)}`);

const seconds = (iso: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
const pad = (n: number): string => String(n).padStart(2, '0');

/** How long ago: `12s`, `4m`, `1h`, `2d` (whole units, rounded down). */
export function age(iso: string, now: number): string {
  const s = seconds(iso, now);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

/** A running timer since `iso`: `m:ss`, or `h:mm:ss` from an hour. */
export function elapsed(iso: string, now: number): string {
  const s = seconds(iso, now);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Local wall-clock `HH:MM:SS` (`HH:MM` without `seconds`). */
export function clockTime(iso: string, seconds = true): string {
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return seconds ? `${hm}:${pad(d.getSeconds())}` : hm;
}

export const shortId = (id: string): string => id.slice(0, 12);

/** A path with the user's home folder as `~` (`/Users/me/.ando` → `~/.ando`, `C:\Users\me\x` → `~\x`); others unchanged. */
export function abbreviateHome(p: string): string {
  const m = /^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[\\/])/.exec(p);
  return m === null ? p : `~${p.slice(m[0].length)}`;
}
