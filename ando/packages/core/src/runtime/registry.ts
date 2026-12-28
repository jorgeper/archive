import { AndoError, type Harness } from '@ando/protocol';
import type { RuntimeAdapter } from './adapter.js';

/** Maps harness names to adapters. Registering an existing name replaces it. */
export class RuntimeRegistry {
  private readonly adapters = new Map<Harness, RuntimeAdapter>();

  register(adapter: RuntimeAdapter): void {
    this.adapters.set(adapter.name, adapter);
  }

  get(name: Harness): RuntimeAdapter {
    const adapter = this.adapters.get(name);
    if (adapter === undefined) {
      throw new AndoError('E_UNSUPPORTED', `Unsupported harness: ${name}`, { harness: name });
    }
    return adapter;
  }

  names(): Harness[] {
    return [...this.adapters.keys()];
  }
}
