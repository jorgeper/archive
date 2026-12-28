import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AndoHome } from '@ando/core';

/** A fresh initialized home under a tmp dir, removed afterwards. */
export async function withTmpHome(fn: (home: AndoHome) => void | Promise<void>, opts: { init?: boolean } = {}): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-cli-'));
  try {
    const home = new AndoHome(path.join(dir, 'home'));
    if (opts.init !== false) home.init();
    await fn(home);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
