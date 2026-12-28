import type {
  AuthStatus,
  Harness,
  ImageMediaType,
  InputKind,
  InputRequest,
  InputResponse,
  RuntimeEvent,
  SessionRecord,
  SessionSnapshot,
} from '@ando/protocol';

export type { AuthStatus } from '@ando/protocol';

/** `images`: the harness takes image attachments on a turn (the runner refuses them otherwise, `E_UNSUPPORTED`). */
export type RuntimeCapabilities = {
  resume: boolean;
  interrupt: boolean;
  permissions: boolean;
  questions: boolean;
  partial_messages: boolean;
  images: boolean;
};
/**
 * An image sent with a turn, both ways an adapter may want it: the bytes (base64, for a harness that takes
 * content blocks) and the saved file's absolute `path` (for one that takes files).
 */
export type RuntimeAttachment = { kind: 'image'; media_type: ImageMediaType; name: string; data: string; path: string };
/** What `RuntimeHandle.send` takes: the text and the images (absent or empty when none). */
export type RuntimeTurn = { turn_id: string; text: string; attachments?: RuntimeAttachment[] };
export type PreparedSession = { session: SessionRecord; snapshot: SessionSnapshot; session_dir: string; memory_overview: string; resume_id: string | null };
export type TurnOutcome = { turn_id: string; status: 'success' | 'error' | 'interrupted'; runtime_session_id: string | null; usage: unknown | null; cost_usd: number | null; error: string | null };
export interface RuntimeHandlers {
  onEvent(ev: RuntimeEvent): void;
  onInputRequested(req: { native_ref: string; kind: InputKind; prompt: InputRequest['prompt']; turn_id: string }): void;
  onTurnCompleted(outcome: TurnOutcome): void;
  onExit(info: { code: number | null; reason: string }): void;
}
export interface RuntimeHandle {
  send(turn: RuntimeTurn): Promise<void>;
  respondInput(native_ref: string, response: InputResponse): Promise<void>;
  interrupt(): Promise<void>;
  stop(): Promise<void>;
}
export interface RuntimeAdapter {
  readonly name: Harness;
  capabilities(): RuntimeCapabilities;
  validate(prep: PreparedSession): Promise<{ ok: true } | { ok: false; errors: string[] }>;
  start(prep: PreparedSession, handlers: RuntimeHandlers): Promise<RuntimeHandle>;
  authStatus(): Promise<AuthStatus>;
}
