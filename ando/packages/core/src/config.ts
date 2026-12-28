import { type AndoConfig, ConfigSchema } from '@ando/protocol';
import { readYaml } from './fs/atomic.js';
import type { AndoHome } from './home.js';

export { ConfigSchema, type AndoConfig } from '@ando/protocol';

export function loadConfig(home: AndoHome): AndoConfig {
  return readYaml(home.configPath, ConfigSchema);
}
