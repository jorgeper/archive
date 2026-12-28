import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Reloader } from '../src/ui/tui/reloader.js';

type Deferred = { resolve: (commit: () => void) => void; reject: (err: unknown) => void };

describe('Reloader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces schedules within one window into a single trailing load', async () => {
    const commits: string[] = [];
    const load = vi.fn(async (k: string) => () => commits.push(k));
    const r = new Reloader<string>(200, load, () => {});
    r.schedule('sessions');
    await vi.advanceTimersByTimeAsync(50);
    r.schedule('sessions');
    r.schedule('sessions', 'inbox');
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(150);
    // One load for three `sessions` triggers, 200 ms after the first; `inbox` has its own window.
    expect(load.mock.calls.map((c) => c[0])).toEqual(['sessions']);
    await vi.advanceTimersByTimeAsync(50);
    expect(load.mock.calls.map((c) => c[0])).toEqual(['sessions', 'inbox']);
    expect(commits).toEqual(['sessions', 'inbox']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a schedule during an in-flight load gets exactly one trailing load; nothing is lost', async () => {
    const pending: Deferred[] = [];
    const commits: number[] = [];
    const load = vi.fn(() => new Promise<() => void>((resolve, reject) => pending.push({ resolve, reject })));
    const r = new Reloader<string>(200, load, () => {});
    r.schedule('sessions');
    await vi.advanceTimersByTimeAsync(200);
    expect(load).toHaveBeenCalledTimes(1);
    // While the first load is in flight, two more triggers arrive.
    r.schedule('sessions');
    r.schedule('sessions');
    await vi.advanceTimersByTimeAsync(200);
    expect(load).toHaveBeenCalledTimes(2);
    // The first answer arrives late: superseded, so it does not overwrite the newer one.
    pending[1]?.resolve(() => commits.push(2));
    pending[0]?.resolve(() => commits.push(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(commits).toEqual([2]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('now() loads at once and cancels the pending trailing load', async () => {
    const load = vi.fn(async () => () => {});
    const r = new Reloader<string>(200, load, () => {});
    r.schedule('agents');
    await r.now('agents');
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('routes a failed load to onError and clear() drops pending loads', async () => {
    const onError = vi.fn();
    const r = new Reloader<string>(200, async () => {
      throw new Error('boom');
    }, onError);
    r.schedule('mcp');
    await vi.advanceTimersByTimeAsync(200);
    expect(onError).toHaveBeenCalledTimes(1);
    r.schedule('mcp');
    r.clear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
