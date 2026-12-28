import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/fs/atomic.js';
import { AndoHome } from '../../src/home.js';

export async function withTmpHome(fn: (home: AndoHome) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-test-'));
  try {
    const home = new AndoHome(path.join(dir, 'home'));
    home.init();
    await fn(home);
  } finally {
    removeTree(dir);
  }
}
