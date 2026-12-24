import type { NextFunction, Request, Response } from 'express';

export class IamError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'IamError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendIamError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): void {
  res.status(status).json({
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  });
}

export function iamNotFoundHandler(_req: Request, res: Response): void {
  sendIamError(res, 404, 'not_found', 'Không tìm thấy tài nguyên API.');
}

export function iamErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof IamError) {
    sendIamError(res, error.status, error.code, error.message, error.details);
    return;
  }

  const errorType =
    typeof error === 'object' && error !== null && 'type' in error
      ? (error as { type?: unknown }).type
      : undefined;

  if (errorType === 'entity.too.large') {
    sendIamError(res, 413, 'payload_too_large', 'Dữ liệu gửi lên vượt quá giới hạn cho phép.');
    return;
  }
  if (errorType === 'entity.parse.failed') {
    sendIamError(res, 400, 'invalid_json', 'Dữ liệu JSON không hợp lệ.');
    return;
  }

  console.error('Unhandled IAM API error:', error instanceof Error ? error.message : 'Unknown error');
  sendIamError(res, 500, 'internal_error', 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.');
}
