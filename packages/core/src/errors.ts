/** Códigos de salida de `hangar` (especificación, sección 11). */
export const ExitCode = {
  OK: 0,
  UNEXPECTED: 1,
  INVALID: 2,
  NOT_FOUND: 3,
  FORBIDDEN: 4,
  FAILED_REVERTED: 5,
} as const;

/** Códigos de salida de `ci-gate` (especificación, sección 5). */
export const GateExit = {
  OK: 0,
  UNEXPECTED: 1,
  INVALID: 2,
  NO_TARGET: 3,
  FORBIDDEN: 4,
  DEPLOY_REVERTED: 5,
  MIGRATION_FAILED: 6,
  LOCKED: 7,
} as const;

/** Error con mensaje para personas (en español) y código de salida. */
export class HangarError extends Error {
  readonly exitCode: number;
  readonly details?: unknown;

  constructor(message: string, exitCode: number = ExitCode.UNEXPECTED, details?: unknown) {
    super(message);
    this.name = 'HangarError';
    this.exitCode = exitCode;
    this.details = details;
  }
}

export class InvalidInputError extends HangarError {
  constructor(message: string, details?: unknown) {
    super(message, ExitCode.INVALID, details);
    this.name = 'InvalidInputError';
  }
}

export class NotFoundError extends HangarError {
  constructor(message: string, details?: unknown) {
    super(message, ExitCode.NOT_FOUND, details);
    this.name = 'NotFoundError';
  }
}

export class ForbiddenError extends HangarError {
  constructor(message: string, details?: unknown) {
    super(message, ExitCode.FORBIDDEN, details);
    this.name = 'ForbiddenError';
  }
}

/** Operación fallida que se revirtió (código 5). `gateCode` permite distinguir migración fallida (6). */
export class RevertedError extends HangarError {
  readonly gateCode: number;
  constructor(message: string, gateCode: number = GateExit.DEPLOY_REVERTED, details?: unknown) {
    super(message, ExitCode.FAILED_REVERTED, details);
    this.name = 'RevertedError';
    this.gateCode = gateCode;
  }
}

export class LockedError extends HangarError {
  constructor(message: string) {
    super(message, ExitCode.FAILED_REVERTED);
    this.name = 'LockedError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
