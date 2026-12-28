import { type AndoApp, type AndoMethod, nowIso } from '@ando/core';
import { AndoError, type EventType, EventTypeSchema, TurnAttachmentsSchema } from '@ando/protocol';
import { z } from 'zod';
import type { ConnectionSubscriptions } from './subscriptions.js';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogFn = (level: LogLevel, msg: string, data?: unknown) => void;

export type RouteMethod = AndoMethod | 'observe.subscribe' | 'observe.subscribe_all' | 'observe.unsubscribe';

/** What the router knows about the calling connection. */
export type RouterContext = { client: string; subscriptions: ConnectionSubscriptions };
export type RouterRequest = { method: string; params: unknown; idempotency_key?: string };

export interface Router {
  /** Resolves with a JSON value (never `undefined`) or rejects with an `AndoError`. */
  dispatch(req: RouterRequest, ctx: RouterContext): Promise<unknown>;
}

const str = z.string().min(1);
const text = z.string();
const flag = z.boolean().optional();
const cursor = z.number().int().min(0);
const count = z.number().int().min(1);
const none = z.strictObject({});
const byId = z.strictObject({ id: str });
const byName = z.strictObject({ name: str });
const byRef = z.strictObject({ ref: str });
/** Overwritten with the connection's identity; accepted only so a well-meaning caller is not rejected. */
const client = z.string().optional();
const harness = z.enum(['claude-code', 'fake']);

export const METHOD_SCHEMAS: Record<RouteMethod, z.ZodType> = {
  'agent.create': z.strictObject({ definition: z.unknown() }),
  'agent.list': none,
  'agent.show': byRef,
  'agent.update': z.strictObject({ ref: str, definition: z.unknown() }),
  'agent.clone': z.strictObject({ ref: str, new_name: str }),
  'agent.delete': z.strictObject({ ref: str, confirmed: flag }),

  'skill.add': z.strictObject({ name: str, path: str, replace: flag }),
  'skill.list': none,
  'skill.show': byName,
  'skill.remove': byName,

  'mcp.add': z.strictObject({ name: str, definition: z.unknown(), replace: flag }),
  'mcp.list': none,
  'mcp.show': byName,
  'mcp.remove': byName,

  'memory.list': z.strictObject({ agent: str }),
  'memory.read': z.strictObject({ agent: str, key: str }),
  'memory.write': z.strictObject({ agent: str, key: str, content: text, expected_revision: cursor.optional() }),
  'memory.search': z.strictObject({ agent: str, query: text, limit: count.optional() }),

  'session.create': z.strictObject({
    agent: str,
    task: text,
    workspace: str.optional(),
    harness: harness.optional(),
    model: str.optional(),
    effort: str.optional(),
    allow_shared_workspace: flag,
  }),
  'session.list': none,
  'session.show': byId,
  'session.turns': byId,
  'session.send': z.strictObject({ id: str, text, attachments: TurnAttachmentsSchema.optional(), client, lease_id: str.optional() }),
  'session.events': z.strictObject({ id: str, after: cursor.optional(), limit: count.optional() }),
  'session.interrupt': byId,
  'session.stop': byId,
  'session.resume': byId,
  'session.complete': byId,
  'session.reopen': byId,
  'session.delete': z.strictObject({ id: str, confirmed: flag }),

  'events.recent': z.strictObject({ limit: count.max(500).optional(), types: z.array(EventTypeSchema).optional() }),

  'input.list': z.strictObject({ session: str.optional(), status: z.enum(['pending', 'resolved', 'invalidated']).optional() }),
  'input.show': byId,
  'input.respond': z.strictObject({ id: str, response: z.unknown(), client, lease_id: str.optional() }),

  'control.acquire': z.strictObject({ session: str, client }),
  'control.release': z.strictObject({ lease_id: str }),

  'auth.status': z.strictObject({ harness }),
  'server.status': none,
  'server.stop': z.strictObject({ force: flag }),

  'cost.summary': z.strictObject({ agent: str.optional(), utc_offset_minutes: z.number().int().min(-840).max(840).optional() }),
  'config.show': none,
  'config.update': z.strictObject({ config: z.unknown() }),
  'server.log': z.strictObject({ lines: count.max(2000).optional() }),

  'observe.subscribe': z.strictObject({ id: str, after: cursor.default(0) }),
  'observe.subscribe_all': z.strictObject({ types: z.array(EventTypeSchema).optional() }),
  'observe.unsubscribe': z.strictObject({ subscription: str }),
};

/** Methods whose lease-owner identity is the connection, never the caller. */
const CLIENT_BOUND = new Set<string>(['control.acquire', 'session.send', 'input.respond']);
/** Connection-scoped or lifecycle methods: an idempotency key is ignored. */
const NOT_CACHEABLE = new Set<string>(['observe.subscribe', 'observe.subscribe_all', 'observe.unsubscribe', 'server.stop']);

const isRouteMethod = (m: string): m is RouteMethod => Object.hasOwn(METHOD_SCHEMAS, m);

type IdempotencyRow = { method: string; result: string };

export function createRouter(app: AndoApp, opts: { log?: LogFn } = {}): Router {
  const log: LogFn = opts.log ?? (() => {});
  const inFlight = new Map<string, { method: string; result: Promise<unknown> }>();
  const select = app.db.raw.prepare('SELECT method, result FROM idempotency WHERE key = ?');
  const insert = app.db.raw.prepare(
    'INSERT OR IGNORE INTO idempotency (key, method, result, created_at) VALUES (?, ?, ?, ?)',
  );

  const stored = (key: string, method: string): { hit: true; result: unknown } | { hit: false } => {
    const row = select.get(key) as IdempotencyRow | undefined;
    if (row === undefined) return { hit: false };
    if (row.method !== method) throw conflict(key, row.method);
    return { hit: true, result: JSON.parse(row.result) as unknown };
  };

  const idempotent = (key: string, method: string, run: () => Promise<unknown>): Promise<unknown> => {
    const prior = stored(key, method);
    if (prior.hit) return Promise.resolve(prior.result);
    const flying = inFlight.get(key);
    if (flying !== undefined) {
      if (flying.method !== method) return Promise.reject(conflict(key, flying.method));
      return flying.result;
    }
    const result = run()
      .then((value) => {
        const info = insert.run(key, method, JSON.stringify(value), nowIso());
        if (info.changes === 0) {
          const winner = stored(key, method);
          if (winner.hit) return winner.result;
        }
        return value;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, { method, result });
    return result;
  };

  const invoke = async (method: RouteMethod, params: Record<string, unknown>, ctx: RouterContext): Promise<unknown> => {
    switch (method) {
      case 'observe.subscribe':
        return ctx.subscriptions.subscribe(params['id'] as string, params['after'] as number);
      case 'observe.subscribe_all':
        return ctx.subscriptions.subscribeAll(params['types'] as EventType[] | undefined);
      case 'observe.unsubscribe':
        ctx.subscriptions.unsubscribe(params['subscription'] as string);
        return {};
      default: {
        const fn = app[method] as (p: unknown) => unknown;
        return (await fn.call(app, params)) ?? null;
      }
    }
  };

  return {
    async dispatch(req, ctx) {
      const { method } = req;
      try {
        if (!isRouteMethod(method)) throw new AndoError('E_NOT_FOUND', `Unknown method: ${method}`, { method });
        const parsed = METHOD_SCHEMAS[method].safeParse(req.params ?? {});
        if (!parsed.success) {
          const issues = parsed.error.issues.map((i) => ({ path: i.path.map(String), code: i.code, message: i.message }));
          throw new AndoError('E_VALIDATION', `Invalid params for ${method}`, { method, issues });
        }
        const params = { ...(parsed.data as Record<string, unknown>) };
        if (CLIENT_BOUND.has(method)) params['client'] = ctx.client;
        const run = (): Promise<unknown> => invoke(method, params, ctx);
        const key = req.idempotency_key;
        return await (key !== undefined && !NOT_CACHEABLE.has(method) ? idempotent(key, method, run) : run());
      } catch (err) {
        if (err instanceof AndoError) throw err;
        const message = err instanceof Error ? err.message : String(err);
        log('error', `unexpected error in ${method}: ${message}`, {
          method,
          client: ctx.client,
          stack: err instanceof Error ? err.stack : undefined,
        });
        throw new AndoError('E_INTERNAL', message);
      }
    },
  };
}

function conflict(key: string, storedMethod: string): AndoError {
  return new AndoError('E_CONFLICT', `Idempotency key ${key} was already used for ${storedMethod}`, { key });
}
