export const ErrorCodes = {
  E_NOT_FOUND: 3,
  E_CONFLICT: 4,
  E_BUSY: 4,
  E_CAPACITY: 4,
  E_CONTROLLER_HELD: 4,
  E_REFERENCED: 4,
  E_VALIDATION: 5,
  E_STATE: 5,
  E_CONFIRMATION_REQUIRED: 5,
  E_UNSUPPORTED: 5,
  E_SERVER_UNAVAILABLE: 6,
  E_PROTOCOL_VERSION: 6,
  E_AUTH_REQUIRED: 7,
  E_RUNTIME: 8,
  E_INTERNAL: 1,
} as const;

export type ErrorCode = keyof typeof ErrorCodes;

export class AndoError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AndoError';
  }

  get exitCode(): number {
    return ErrorCodes[this.code];
  }

  toJSON(): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}
