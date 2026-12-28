import { describe, expect, it } from 'vitest';
import { codeOf, newSession, withApp } from './helpers/app.js';

describe('ControllerLeases', () => {
  it('acquire sets holder and emits controller.acquired; same client is idempotent', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const a = c.app.leases.acquire(s.id, 'A');
      expect(a.lease_id).toMatch(/^ctl_/);
      expect(c.app.leases.holder(s.id)).toMatchObject({ lease_id: a.lease_id, client: 'A' });
      expect(c.app.leases.acquire(s.id, 'A')).toEqual(a);
      const evs = c.app.events.list(s.id).filter((e) => e.type === 'controller.acquired');
      expect(evs).toHaveLength(1);
      expect(evs[0]?.payload).toEqual({ lease_id: a.lease_id, client: 'A' });
    }));

  it('second client gets E_CONTROLLER_HELD with holder details', () =>
    withApp(async (c) => {
      const s = newSession(c);
      c.app.leases.acquire(s.id, 'A');
      expect(await codeOf(() => c.app.leases.acquire(s.id, 'B'))).toBe('E_CONTROLLER_HELD');
      try {
        c.app.leases.acquire(s.id, 'B');
        expect.unreachable();
      } catch (e) {
        expect((e as { details?: Record<string, unknown> }).details).toMatchObject({ client: 'A' });
      }
    }));

  it('release clears holder, emits event, and is idempotent', () =>
    withApp(async (c) => {
      const s = newSession(c);
      const { lease_id } = c.app.leases.acquire(s.id, 'A');
      c.app.leases.release(lease_id);
      c.app.leases.release(lease_id);
      expect(c.app.leases.holder(s.id)).toBeNull();
      expect(c.app.events.list(s.id).filter((e) => e.type === 'controller.released')).toHaveLength(1);
    }));

  it('releaseAllForClient releases every session held by the client', () =>
    withApp(async (c) => {
      const s1 = newSession(c);
      const s2 = newSession(c);
      const s3 = newSession(c);
      c.app.leases.acquire(s1.id, 'A');
      c.app.leases.acquire(s2.id, 'A');
      c.app.leases.acquire(s3.id, 'B');
      expect(c.app.leases.releaseAllForClient('A').sort()).toEqual([s1.id, s2.id].sort());
      expect(c.app.leases.holder(s1.id)).toBeNull();
      expect(c.app.leases.holder(s2.id)).toBeNull();
      expect(c.app.leases.holder(s3.id)).not.toBeNull();
    }));

  it('acquire on a missing session is E_NOT_FOUND', () =>
    withApp(async (c) => {
      expect(await codeOf(() => c.app.leases.acquire('ses_nope', 'A'))).toBe('E_NOT_FOUND');
    }));

  it('the connection holding the lease may send without lease_id', () =>
    withApp(async (c) => {
      const s = newSession(c);
      c.app['control.acquire']({ session: s.id, client: 'A' });
      expect(await codeOf(() => c.app['session.send']({ id: s.id, text: 'fake: delta a', client: 'B' }))).toBe('E_CONTROLLER_HELD');
      await expect(c.app['session.send']({ id: s.id, text: 'fake: delta a', client: 'A' })).resolves.toHaveProperty('turn_id');
    }));
});
