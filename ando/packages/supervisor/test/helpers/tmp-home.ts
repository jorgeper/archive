import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AndoHome } from '@ando/core';

export async function withTmpHome(fn: (home: AndoHome) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ando-test-'));
  try {
    const home = new AndoHome(path.join(dir, 'home'));
    home.init();
    await fn(home);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function waitFor(cond: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
