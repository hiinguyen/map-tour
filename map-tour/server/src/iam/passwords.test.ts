import { describe, expect, it } from 'vitest';
import {
  ARGON2_OPTIONS,
  COMMON_PASSWORDS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  assertPasswordPolicy,
  hashPassword,
  validatePasswordPolicy,
  verifyDummyPassword,
  verifyPassword,
} from './passwords.js';
import { IamError } from './errors.js';

describe('IAM passwords (Argon2id + policy)', () => {
  it('embeds at least 100 common passwords in the blocklist', () => {
    expect(COMMON_PASSWORDS.size).toBeGreaterThanOrEqual(100);
  });

  it('enforces length, email equality, common-password list, and NFKC normalization', () => {
    expect(validatePasswordPolicy('short9999').valid).toBe(false);
    expect(validatePasswordPolicy('a'.repeat(PASSWORD_MAX_LENGTH + 1)).valid).toBe(false);
    expect(validatePasswordPolicy('x'.repeat(PASSWORD_MIN_LENGTH) + '!Z9').valid).toBe(true);

    // Rejects password equal to email (case-insensitive)
    expect(validatePasswordPolicy('User@Example.COM', 'user@example.com').valid).toBe(false);

    // Rejects common passwords (case-insensitive)
    expect(validatePasswordPolicy('Password123').valid).toBe(false);
    expect(validatePasswordPolicy('1234567890').valid).toBe(false);
    expect(validatePasswordPolicy('QWERTYUIOP').valid).toBe(false);

    // Rejects full-width NFKC equivalent of a common password
    expect(validatePasswordPolicy('Ｐａｓｓｗｏｒｄ１２３').valid).toBe(false);

    expect(() => assertPasswordPolicy('password123')).toThrow(IamError);
  });

  it('hashes with OWASP Argon2id parameters and unique random salts, and verifies NFKC-normalized input', async () => {
    const plain = 'LangNghe-TruyenThong#2026!';
    const hash1 = await hashPassword(plain);
    const hash2 = await hashPassword(plain);

    expect(hash1).toMatch(
      new RegExp(
        `^\\$argon2id\\$v=19\\$m=${ARGON2_OPTIONS.memoryCost},t=${ARGON2_OPTIONS.timeCost},p=${ARGON2_OPTIONS.parallelism}\\$`,
      ),
    );
    expect(hash1).not.toBe(hash2);

    await expect(verifyPassword(hash1, plain)).resolves.toBe(true);
    await expect(verifyPassword(hash1, 'Wrong-Password#2026!')).resolves.toBe(false);
    await expect(verifyPassword('not-a-valid-phc-hash', plain)).resolves.toBe(false);

    // NFKC compatibility equivalence: full-width digits match ASCII digits
    const nfkcInput = 'LangNghe-TruyenThong#２０２６!';
    await expect(verifyPassword(hash1, nfkcInput)).resolves.toBe(true);
  });

  it('runs dummy-hash verification without throwing', async () => {
    await expect(verifyDummyPassword('Any-Password-Attempt-2026!')).resolves.toBeUndefined();
  });
});
