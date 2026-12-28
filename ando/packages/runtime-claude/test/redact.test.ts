import { McpDefinitionSchema } from '@ando/protocol';
import { redact, secretsFromEnv } from '../src/index.js';

describe('redact', () => {
  it('redacts Anthropic keys', () => {
    expect(redact('key=sk-ant-api03-abc_D-9 end')).toBe('key=[redacted] end');
  });

  it('redacts bearer tokens but keeps the word Bearer', () => {
    expect(redact('Authorization: Bearer xyz.123')).toBe('Authorization: Bearer [redacted]');
  });

  it('redacts known secret values literally, longest first', () => {
    expect(redact('tok secret-value-123 and secret-v', ['secret-v', 'secret-value-123'])).toBe('tok [redacted] and [redacted]');
    expect(redact('a+b.c*d? and axbxcxdx', ['a+b.c*d?'])).toBe('[redacted] and axbxcxdx');
  });

  it('skips secrets shorter than 8 characters', () => {
    expect(redact('the cat sat', ['cat'])).toBe('the cat sat');
    expect(redact('pw=abcd1234 ok', ['abcd1234'])).toBe('pw=[redacted] ok');
  });

  it('ignores empty secrets and leaves clean text alone', () => {
    expect(redact('nothing to see', [''])).toBe('nothing to see');
  });
});

describe('secretsFromEnv', () => {
  it('collects the values of every from_env var that is set', () => {
    const servers = [
      { name: 's', definition: McpDefinitionSchema.parse({ schema_version: 1, type: 'stdio', command: 'x', env: { A: { from_env: 'TOK' }, B: { from_env: 'UNSET' } } }) },
      { name: 'h', definition: McpDefinitionSchema.parse({ schema_version: 1, type: 'http', url: 'https://x.test', headers: { H: { from_env: 'HDR' } } }) },
    ];
    expect(secretsFromEnv(servers, { TOK: 'secret-value-123', HDR: 'header-secret-456', OTHER: 'not-referenced' }).sort()).toEqual([
      'header-secret-456',
      'secret-value-123',
    ]);
  });
});
