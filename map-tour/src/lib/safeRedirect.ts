/**
 * Strict allow-list sanitizer for post-login `?next=` redirect targets.
 *
 * Defends against open-redirect patterns (including backslash tricks like `/\evil`,
 * `/%5Cevil`, `/%2F%2Fevil`, `/\/x`, control characters, protocol-relative `//evil`,
 * and scheme URLs like `https://evil` or `javascript:alert(1)`).
 */
const ALLOWED_NEXT_PATH_RE = /^\/(?![/\\])[A-Za-z0-9\-._~%/?=&#]*$/;
const CONTROL_OR_BACKSLASH_RE = /[\u0000-\u001F\u007F\\]/;

export const DEFAULT_POST_LOGIN_PATH = '/tai-khoan';

export function sanitizeNextPath(
  raw: string | null | undefined,
  fallback: string = DEFAULT_POST_LOGIN_PATH,
): string {
  if (!raw || typeof raw !== 'string') {
    return fallback;
  }

  // Reject raw control chars (tabs, newlines, NUL) or backslashes before trimming/decoding
  if (CONTROL_OR_BACKSLASH_RE.test(raw)) {
    return fallback;
  }

  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('//') || !ALLOWED_NEXT_PATH_RE.test(trimmed)) {
    return fallback;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return fallback;
  }

  if (
    CONTROL_OR_BACKSLASH_RE.test(decoded) ||
    decoded.includes('//') ||
    !ALLOWED_NEXT_PATH_RE.test(decoded)
  ) {
    return fallback;
  }

  // Guard against double-encoded backslashes or slashes (%255C, %252F%252F)
  if (/%5c/i.test(decoded) || /%2f%2f/i.test(decoded)) {
    return fallback;
  }

  const pathOnly = decoded.split(/[?#]/, 1)[0];
  if (pathOnly === '/dang-nhap' || pathOnly === '/dang-ky' || pathOnly === '/admin/login') {
    return fallback;
  }

  return trimmed;
}
