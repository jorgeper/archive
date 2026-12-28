export const PACKAGE_NAME = '@ando/cli';
export { DEFAULT_CONNECT_TIMEOUT_MS, Client } from './client/connection.js';
export { ensureSupervisor, probeSocket } from './client/autostart.js';
export { buildProgram, type ProgramOptions } from './program.js';
export type { Ctx, GlobalOpts, Streams } from './context.js';
export { ExitSignal, HINTS, SESSION_HINTS, exitWith, withHint, withSessionHint } from './errors.js';
export { Output } from './output.js';
