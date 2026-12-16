export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'AUTH_REQUIRED'
  | 'PERM_DENIED'
  | 'SCOPE_DENIED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'ACTION_EXPIRED'
  | 'RATE_LIMITED'
  | 'INTERNAL'
  | 'DB_UNAVAILABLE';

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public status = 400,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export class ForbiddenError extends AppError {
  constructor(code: 'PERM_DENIED' | 'SCOPE_DENIED', message: string, details?: Record<string, unknown>) {
    super(code, message, 403, details);
  }
}

export class NotFoundError extends AppError {
  constructor(message = '没有找到对应的数据', details?: Record<string, unknown>) {
    super('NOT_FOUND', message, 404, details);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFLICT', message, 409, details);
  }
}

export class ToolError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
