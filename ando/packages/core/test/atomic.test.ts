import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readYaml, sha256Dir, writeFileAtomic, writeYamlAtomic } from '../src/fs/atomic.js';
import { withTmpHome } from './helpers/tmp-home.js';

describe('atomic files', () => {
  it('writeFileAtomic leaves no tmp sibling and applies mode', async () => {
    await withTmpHome((home) => {
      const p = path.join(home.root, 'a.txt');
      writeFileAtomic(p, 'one', 0o600);
      writeFileAtomic(p, 'two', 0o600);
      expect(readFileSync(p, 'utf8')).toBe('two');
      expect(statSync(p).mode & 0o777).toBe(0o600);
      expect(readdirSync(home.root).filter((f) => f.includes('.tmp'))).toEqual([]);
    });
  });

  it('readYaml round-trips and rejects wrong shape with E_VALIDATION', async () => {
    await withTmpHome((home) => {
      const p = path.join(home.root, 'x.yaml');
      const schema = z.strictObject({ n: z.number() });
      writeYamlAtomic(p, { n: 1 });
      expect(readYaml(p, schema)).toEqual({ n: 1 });
      writeYamlAtomic(p, { n: 'nope' });
      try {
        readYaml(p, schema);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(AndoError);
        expect((e as AndoError).code).toBe('E_VALIDATION');
        expect(Array.isArray((e as AndoError).details?.['issues'])).toBe(true);
      }
    });
  });

  it('sha256Dir is stable and content-sensitive', async () => {
    await withTmpHome((home) => {
      const d = path.join(home.root, 'tree');
      mkdirSync(path.join(d, 'sub'), { recursive: true });
      writeFileAtomic(path.join(d, 'a'), 'A');
      writeFileAtomic(path.join(d, 'sub', 'b'), 'B');
      const h1 = sha256Dir(d);
      writeFileAtomic(path.join(d, 'a'), 'A');
      expect(sha256Dir(d)).toBe(h1);
      writeFileAtomic(path.join(d, 'a'), 'A2');
      expect(sha256Dir(d)).not.toBe(h1);
    });
  });
});

describe('readYaml failures', () => {
  it('missing file -> E_NOT_FOUND with path', async () => {
    await withTmpHome((home) => {
      const p = path.join(home.root, 'missing.yaml');
      try {
        readYaml(p, z.unknown());
        expect.unreachable();
      } catch (e) {
        expect((e as AndoError).code).toBe('E_NOT_FOUND');
        expect((e as AndoError).details).toEqual({ path: p });
      }
    });
  });

  it('invalid YAML syntax -> E_VALIDATION with cause', async () => {
    await withTmpHome((home) => {
      const p = path.join(home.root, 'bad.yaml');
      writeFileAtomic(p, 'foo: [unclosed');
      try {
        readYaml(p, z.unknown());
        expect.unreachable();
      } catch (e) {
        expect((e as AndoError).code).toBe('E_VALIDATION');
        expect(typeof (e as AndoError).details?.['cause']).toBe('string');
        expect((e as AndoError).details?.['path']).toBe(p);
      }
    });
  });

  it('schema failure message names the first issue', async () => {
    await withTmpHome((home) => {
      const p = path.join(home.root, 's.yaml');
      writeYamlAtomic(p, { n: 'x' });
      expect(() => readYaml(p, z.strictObject({ n: z.number() }))).toThrow(/n:/);
    });
  });
});
