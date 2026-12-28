import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { AndoError } from '@ando/protocol';
import type { Ctx } from '../context.js';

async function readStdin(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** Reads a UTF-8 file: E_NOT_FOUND when missing, E_VALIDATION when unreadable. */
export function readTextFile(file: string): string {
  const abs = path.resolve(file);
  try {
    return readFileSync(abs, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new AndoError('E_NOT_FOUND', `file not found: ${abs}`, { path: abs });
    throw new AndoError('E_VALIDATION', `cannot read ${abs}: ${(err as Error).message}`, { path: abs });
  }
}

/**
 * Content from `file`, else from piped stdin. A TTY stdin is never read (it would block on the terminal); empty
 * content is E_VALIDATION with `missing` as the message.
 */
export async function readContent(ctx: Ctx, file: string | undefined, missing: string): Promise<string> {
  if (file !== undefined) return readTextFile(file);
  const stream = ctx.streams.stdin ?? process.stdin;
  const content = (stream as { isTTY?: boolean }).isTTY === true ? '' : await readStdin(stream);
  if (content === '') throw new AndoError('E_VALIDATION', missing);
  return content;
}
