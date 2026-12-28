import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const excluded = (rel: string) =>
  rel === `theme${sep}brand.ts` || (rel.startsWith(`theme${sep}themes${sep}`) && rel.endsWith('.ts'));

// Hex colour: # then 3, 4, 6 or 8 hex digits at a non-word boundary.
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/i;
const FUNC = /\b(?:rgba?|hsla?)\(/i;
// A named colour used as a CSS value: after `:` or `,`/`(` in a declaration, or as a quoted string value.
const NAMED = /(?:[:,(=]\s*\{?\s*)['"]?(?:white|black|red|green|yellow|blue|gray|grey|orange|purple|pink|cyan|magenta)\b(?!-)/i;

export function offences(rel: string, text: string): string[] {
  const out: string[] = [];
  text.split('\n').forEach((line, i) => {
    const l = rel.endsWith('.css') ? line.replace(/\/\*.*?\*\//g, '') : line.replace(/\/\/.*$/, '');
    const css = rel.endsWith('.css');
    // Skip CSS selector lines (`#root {`, `a#id,`) and url(#fragment) references.
    if (css && /^[^:]*\{\s*$/.test(l.trim()) ) return;
    const stripped = l.replace(/url\(#[^)]*\)/g, '');
    if (HEX.test(stripped) || FUNC.test(stripped) || NAMED.test(stripped)) out.push(`${rel}:${i + 1}: ${line.trim()}`);
  });
  return out;
}

it('offences() flags colour literals and ignores selectors and fragments', () => {
  expect(offences('a.css', 'a { color: #fff; }')).toHaveLength(1);
  expect(offences('a.css', '  color: #1d2021;')).toHaveLength(1);
  expect(offences('a.css', '  background: rgba(0,0,0,.5);')).toHaveLength(1);
  expect(offences('a.css', '  color: red;')).toHaveLength(1);
  expect(offences('a.tsx', "const c = { color: 'white' };")).toHaveLength(1);
  expect(offences('a.tsx', '<path fill="red"/>')).toHaveLength(1);
  expect(offences('a.ts', "const c = 'red';")).toHaveLength(1);
  expect(offences('a.css', '#root {')).toHaveLength(0);
  expect(offences('a.css', '  fill: url(#grad);')).toHaveLength(0);
  expect(offences('a.css', '  color: var(--fg0); /* red */')).toHaveLength(0);
  expect(offences('a.ts', "const id = 'ses_abcdef';")).toHaveLength(0);
});

it('every colour in src comes from the theme tokens', () => {
  const found = walk(SRC)
    .filter((p) => /\.(ts|tsx|css)$/.test(p))
    .map((p) => ({ p, rel: relative(SRC, p) }))
    .filter(({ rel }) => !excluded(rel))
    .flatMap(({ p, rel }) => offences(rel, readFileSync(p, 'utf8')));
  expect(found, `literal colours (use var(--token)):\n${found.join('\n')}`).toEqual([]);
});
