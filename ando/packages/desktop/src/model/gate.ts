import { AndoError } from '@ando/protocol';
import type { Feature } from './snapshot.js';

/** The read method of each Phase 3 feature: the call that tells whether the running supervisor has it. */
export const FEATURE_METHODS: Record<Feature, string> = { cost: 'cost.summary', config: 'config.show', log: 'server.log' };

/** Every Phase 3 method of each feature: its read method plus the writes (`config.update`). */
export const FEATURE_CALLS: Record<Feature, readonly string[]> = {
  cost: [FEATURE_METHODS.cost],
  config: [FEATURE_METHODS.config, 'config.update'],
  log: [FEATURE_METHODS.log],
};

/**
 * `p`, a call of one of `feature`'s methods. A supervisor older than this app answers an unknown method with the
 * router's `E_NOT_FOUND` carrying `details.method`; when that method is one of `feature`'s it becomes
 * `E_PROTOCOL_VERSION` with a restart hint. Every other outcome passes through, an `E_NOT_FOUND` about a missing
 * record or file (a deleted `config.yaml`, `cost.summary {agent}` for a deleted agent) included.
 */
export async function gated<T>(feature: Feature, p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (!(err instanceof AndoError) || err.code !== 'E_NOT_FOUND') throw err;
    const method = err.details?.['method'];
    if (typeof method !== 'string' || !FEATURE_CALLS[feature].includes(method)) throw err;
    throw new AndoError('E_PROTOCOL_VERSION', 'the running supervisor is older than this app', { hint: 'restart the supervisor' });
  }
}
