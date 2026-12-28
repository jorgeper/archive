import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AndoError } from '@ando/protocol';
import { YAMLError, parse as parseYaml } from 'yaml';

/** Reads an agent definition file (YAML or JSON) into a plain object. */
export function readDefinitionFile(file: string): Record<string, unknown> {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = readFileSync(abs, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new AndoError('E_NOT_FOUND', `file not found: ${abs}`, { path: abs });
    throw new AndoError('E_VALIDATION', `cannot read ${abs}: ${(err as Error).message}`, { path: abs });
  }
  return parseDefinitionText(text, abs);
}

/** Parses definition text (YAML or JSON) into a plain object; `source` names it in errors. */
export function parseDefinitionText(text: string, source: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (err) {
    const full = err instanceof Error ? err.message : String(err);
    const first = full.split('\n')[0]?.trim() ?? full;
    throw new AndoError('E_VALIDATION', `${source} is not valid YAML: ${first}`, {
      path: source,
      ...(err instanceof YAMLError && err.linePos !== undefined ? { line_pos: err.linePos } : {}),
      yaml_error: full,
    });
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new AndoError('E_VALIDATION', `${source} must contain a mapping (an agent definition)`, { path: source });
  }
  return doc as Record<string, unknown>;
}
