export type EngineErrorCode =
  | 'INNINGS_COMPLETE'
  | 'SELECTION_PENDING'
  | 'INVALID_INPUT'
  | 'INVALID_DISMISSAL'
  | 'INVALID_SELECTION'
  | 'INVALID_SETUP'
  | 'NOTHING_TO_UNDO'
  | 'UNKNOWN_EVENT'
  | 'REPLAY_FAILED';

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}
