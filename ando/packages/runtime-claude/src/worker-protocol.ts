import type { PreparedSession, RuntimeAttachment, TurnOutcome } from '@ando/core';
import type { InputKind, InputRequest, InputResponse, RuntimeEvent } from '@ando/protocol';

/**
 * Parent -> worker commands over the fork IPC channel (`serialization: 'json'`). `start` carries the prepared
 * session and env rather than SDK `Options`: options hold functions, so the worker builds them itself.
 */
export type WorkerCommand =
  | { t: 'start'; prep: PreparedSession; env: Record<string, string | undefined> }
  | { t: 'send'; turn_id: string; text: string; attachments?: RuntimeAttachment[] }
  | { t: 'interrupt' }
  | { t: 'respond'; native_ref: string; response: InputResponse }
  | { t: 'stop' };

/** Worker -> parent events. After `fatal` the worker exits 1; the parent reports it as the exit reason. */
export type WorkerEvent =
  | { t: 'ready' }
  | { t: 'event'; ev: RuntimeEvent }
  | { t: 'input'; native_ref: string; kind: InputKind; prompt: InputRequest['prompt']; turn_id: string }
  | { t: 'turn_done'; outcome: TurnOutcome }
  | { t: 'warning'; message: string }
  | { t: 'fatal'; error: string };
