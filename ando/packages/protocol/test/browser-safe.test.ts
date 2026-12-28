import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

describe('@ando/protocol is browser-safe', () => {
  it('no source file imports a node: module', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => {
      const text = readFileSync(`${SRC}${f}`, 'utf8');
      return text.includes("from 'node:") || text.includes("require('node:");
    });
    expect(offenders).toEqual([]);
  });
});
