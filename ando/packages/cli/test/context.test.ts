import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCtx } from '../src/context.js';
import type { Client } from '../src/client/connection.js';

describe('createCtx', () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env['NO_COLOR'];
    delete process.env['NO_COLOR'];
  });
  afterEach(() => {
    if (saved === undefined) delete process.env['NO_COLOR'];
    else process.env['NO_COLOR'] = saved;
  });

  const streams = () => ({ stdout: new PassThrough(), stderr: new PassThrough() });

  it('--no-color on a TTY sets process.env.NO_COLOR so clack (util.styleText) stays colorless', () => {
    const ctx = createCtx({ json: false, color: false, autostart: false }, { streams: streams(), env: { ANDO_HOME: '/tmp/x' }, isTTY: true });
    expect(ctx.color).toBe(false);
    expect(ctx.interactive).toBe(true);
    expect(process.env['NO_COLOR']).toBe('1');
    expect(ctx.env['NO_COLOR']).toBe('1');
  });

  it('color on a TTY leaves NO_COLOR unset', () => {
    const ctx = createCtx({ json: false, color: true, autostart: false }, { streams: streams(), env: { ANDO_HOME: '/tmp/x' }, isTTY: true });
    expect(ctx.color).toBe(true);
    expect(process.env['NO_COLOR']).toBeUndefined();
  });
  it('createCtx with an injected client returns it from ctx.client() and close() leaves it open', async () => {
    let closed = false;
    const fake = { close: () => { closed = true; } } as unknown as Client;
    const ctx = createCtx({ json: false, color: true, autostart: false }, { streams: streams(), env: { ANDO_HOME: '/tmp/x' }, isTTY: false, color: true, client: fake });
    expect(await ctx.client()).toBe(fake);
    expect(ctx.color).toBe(true);
    ctx.close();
    expect(closed).toBe(false);
    expect(createCtx({ json: true, color: true, autostart: false }, { streams: streams(), env: { ANDO_HOME: '/tmp/x' }, isTTY: false, color: true }).color).toBe(false);
  });
});
