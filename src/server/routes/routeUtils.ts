import type { NextFunction, Request, RequestHandler, Response } from 'express';

export {
  AppHttpError,
  sendError,
  errorHandler,
  statusToErrorCode,
  type ApiErrorCode,
  type ApiErrorEnvelope,
  type FieldValidationIssue
} from './httpErrors.js';

export {
  v,
  validateBody,
  validateQuery,
  getValidatedBody,
  getValidatedQuery,
  type ParseResult,
  type Schema,
  type InferSchema
} from './validation.js';

/**
 * Wraps an async Express 4 route handler so rejected promises forward cleanly to Express's
 * error-handling middleware instead of leaving requests hanging or causing unhandled rejections.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => unknown
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function maskApiKey(key?: string | null): string | null {
  if (!key) return null;
  return key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••••••';
}

export function decodeBase64Payload(raw: string): Buffer {
  const trimmed = String(raw || '').trim();
  const cleanBase64 = trimmed.replace(/^data:[^;]+;base64,/, '').trim();
  return cleanBase64 ? Buffer.from(cleanBase64, 'base64') : Buffer.alloc(0);
}
