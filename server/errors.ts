export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class UpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export class ProxmoxHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProxmoxHttpError';
  }
}

/** A failed Proxmox task. Carries the last lines of the task log when available. */
export class MoveError extends Error {
  constructor(
    message: string,
    public readonly log: string | null = null,
  ) {
    super(message);
    this.name = 'MoveError';
  }
}

export function cancelledError(): Error {
  const error = new Error('The migration was cancelled.');
  error.name = 'CancelledError';
  return error;
}

export function isCancelledError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'CancelledError' || error.name === 'AbortError');
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
