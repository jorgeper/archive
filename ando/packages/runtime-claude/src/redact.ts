import type { SessionSnapshot } from '@ando/protocol';

const REDACTED = '[redacted]';

/**
 * Replaces Anthropic API keys, bearer tokens (keeping the word `Bearer`), and every
 * literal in `secrets` of at least `MIN_SECRET_LENGTH` chars (longest first) with `[redacted]`.
 */
/**
 * Literal secrets shorter than this are not redacted: replacing a short value everywhere it
 * occurs would shred ordinary text (and could split earlier `[redacted]` markers).
 */
export const MIN_SECRET_LENGTH = 8;

export function redact(s: string, secrets: readonly string[] = []): string {
  let out = s;
  for (const secret of secrets.filter((x) => x.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join(REDACTED);
  }
  return out.replace(/sk-ant-[A-Za-z0-9_-]+/g, REDACTED).replace(/\b(Bearer\s+)\S+/gi, `$1${REDACTED}`);
}

/** Values of every `from_env` var referenced by the snapshot's MCP servers that is set in `env`. */
export function secretsFromEnv(servers: SessionSnapshot['mcp_servers'], env: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>();
  for (const { definition } of servers) {
    const refs = definition.type === 'stdio' ? definition.env : definition.headers;
    for (const { from_env } of Object.values(refs)) {
      const value = env[from_env];
      if (value) values.add(value);
    }
  }
  return [...values];
}
