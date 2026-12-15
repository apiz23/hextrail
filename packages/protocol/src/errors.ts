import { ERROR_CODES, type ErrorCode } from './types.js';

export interface ProtocolValidationIssue {
  /** Dot-separated field path, or "(root)" when the top-level value is invalid. */
  path: string;
  message: string;
  code: string;
}

/**
 * Typed error thrown by protocol parse helpers when a wire frame, summary payload,
 * or database row fails JSON decoding or Zod schema validation.
 *
 * Never stores the raw payload so logs and crash reports cannot accidentally leak
 * unredacted user prompts or tokens.
 */
export class ProtocolParseError extends Error {
  readonly code: ErrorCode = ERROR_CODES.BAD_REQUEST;
  readonly target: string;
  readonly issues: readonly ProtocolValidationIssue[];

  constructor(
    target: string,
    issues: readonly ProtocolValidationIssue[],
    options?: { message?: string; cause?: unknown },
  ) {
    const summary =
      options?.message ??
      (issues.length > 0
        ? `Invalid ${target}: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`
        : `Invalid ${target}`);
    super(summary, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ProtocolParseError';
    this.target = target;
    this.issues = issues;
    Object.setPrototypeOf(this, ProtocolParseError.prototype);
  }
}

export function isProtocolParseError(value: unknown): value is ProtocolParseError {
  return value instanceof ProtocolParseError;
}
