import argon2 from 'argon2';
import { IamError } from './errors.js';

// OWASP minimum recommended Argon2id parameters (AUTHENTICATION_AND_JWT_ARCHITECTURE.md §2)
export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
  raw: false,
} as const;

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

// Embedded common-password blocklist (>= 100 entries, case-insensitive after NFKC normalization).
// Includes both classic top passwords and 10+ character weak/predictable passwords.
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '12345678901',
  '123456789012',
  '123456789a',
  '123456789@',
  '0123456789',
  '9876543210',
  '0000000000',
  '1111111111',
  '2222222222',
  '3333333333',
  '4444444444',
  '5555555555',
  '6666666666',
  '7777777777',
  '8888888888',
  '9999999999',
  'aaaaaaaaaa',
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'password123!',
  'password@123',
  'password2024',
  'password2025',
  'password2026',
  'passw0rd123',
  'p@ssw0rd123',
  'p@ssword123',
  'qwertyuiop',
  'qwerty1234',
  'qwerty12345',
  'qwerty123456',
  'qwertyuiop1',
  'qwertyuiop123',
  'asdfghjkl1',
  'asdfghjkl123',
  'zxcvbnm123',
  'zxcvbnm1234',
  '1q2w3e4r5t',
  '1q2w3e4r5t6y',
  '1qaz2wsx3edc',
  'qazwsxedcrfv',
  'iloveyou12',
  'iloveyou123',
  'iloveyou1234',
  'admin12345',
  'admin123456',
  'admin@1234',
  'admin@12345',
  'administrator',
  'administrator1',
  'root123456',
  'superadmin',
  'superadmin1',
  'welcome123',
  'welcome1234',
  'welcome@123',
  'letmein123',
  'letmein1234',
  'changeme12',
  'changeme123',
  'changeme1234',
  'default123',
  'default1234',
  'test123456',
  'testing123',
  'testing1234',
  'abc1234567',
  'abcdef1234',
  'abcdefghij',
  'abcdefgh12',
  'football12',
  'football123',
  'baseball12',
  'basketball',
  'sunshine12',
  'sunshine123',
  'princess12',
  'princess123',
  'dragon1234',
  'monkey1234',
  'master1234',
  'shadow1234',
  'trustno123',
  'starwars12',
  'superman12',
  'batman1234',
  'computer12',
  'internet12',
  'secret1234',
  'secret12345',
  'access1234',
  'system1234',
  'service123',
  'support123',
  'manager123',
  'operator12',
  'developer1',
  'vietnam123',
  'vietnam1234',
  'vietnam2024',
  'vietnam2025',
  'vietnam2026',
  'hanoi12345',
  'hanoi123456',
  'saigon1234',
  'matkhau123',
  'matkhau1234',
  'matkhau@123',
  'khongcomatkhau',
  'anhyeuem12',
  'anhyeuem123',
  'emyeuanh12',
  'emyeuanh123',
  'maptour123',
  'maptour1234',
  'map-tour123',
  'dulich1234',
  'dulich12345',
  'langnghe123',
  'nguoiquanly',
  'quantrivien',
  '1231231231',
  '1234123412',
  '1234512345',
  '1122334455',
  '0987654321',
  '5432109876',
]);

export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

export interface PasswordValidationResult {
  valid: boolean;
  reason?: string;
}

export function validatePasswordPolicy(
  password: unknown,
  email?: string,
): PasswordValidationResult {
  if (typeof password !== 'string') {
    return { valid: false, reason: 'Mật khẩu phải là chuỗi ký tự.' };
  }

  const normalized = normalizePassword(password);

  if (normalized.length < PASSWORD_MIN_LENGTH || normalized.length > PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      reason: `Mật khẩu phải có từ ${PASSWORD_MIN_LENGTH} đến ${PASSWORD_MAX_LENGTH} ký tự.`,
    };
  }

  const lowered = normalized.toLowerCase();
  if (email) {
    const normalizedEmail = email.normalize('NFKC').trim().toLowerCase();
    if (normalizedEmail.length > 0 && lowered.trim() === normalizedEmail) {
      return { valid: false, reason: 'Mật khẩu không được trùng với địa chỉ email.' };
    }
  }

  if (COMMON_PASSWORDS.has(lowered.trim())) {
    return { valid: false, reason: 'Mật khẩu quá phổ biến, vui lòng chọn mật khẩu mạnh hơn.' };
  }

  return { valid: true };
}

export function assertPasswordPolicy(password: unknown, email?: string): string {
  const result = validatePasswordPolicy(password, email);
  if (!result.valid) {
    throw new IamError(400, 'weak_password', result.reason ?? 'Mật khẩu không đáp ứng yêu cầu bảo mật.');
  }
  return normalizePassword(password as string);
}

export async function hashPassword(password: string): Promise<string> {
  const normalized = normalizePassword(password);
  return argon2.hash(normalized, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (typeof hash !== 'string' || hash.length === 0 || typeof password !== 'string') {
    return false;
  }
  try {
    return await argon2.verify(hash, normalizePassword(password));
  } catch {
    return false;
  }
}

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash(
      'MapTour-Timing-Mitigation-Dummy-Secret-2026!',
      ARGON2_OPTIONS,
    );
  }
  return dummyHashPromise;
}

/**
 * Runs a real Argon2id verification against a dummy hash with identical cost parameters
 * so login timing does not distinguish unknown emails or temporarily locked accounts.
 */
export async function verifyDummyPassword(password: string): Promise<void> {
  const dummyHash = await getDummyHash();
  try {
    await argon2.verify(dummyHash, normalizePassword(password));
  } catch {
    // Intentionally ignored — timing equalization only.
  }
}
