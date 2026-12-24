// Shared helpers for the Coordinator's independent IAM probes.
// TOTP is implemented here from RFC 6238/4226 with node:crypto (deliberately NOT the server's otpauth library) so that
// the probe verifies the server against an independent implementation.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PW = 'Kh0ng-De-Doan!2026';

export function base32Decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of s.replace(/=+$/, '').toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

export function totpAt(secretBase32, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secretBase32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

// Last used step per secret is kept in a file so that several probe processes never replay a step (the server rejects replays).
const stateFile = (secret) =>
  path.join(process.env.PROBE_STATE_DIR ?? os.tmpdir(), 'iam-probe-totp-' + crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16));
/** Returns a code for a time step not yet used for this secret (waits for the next 30 s step if needed). */
export async function freshTotp(secret) {
  for (;;) {
    const step = Math.floor(Date.now() / 30000);
    let last = -1;
    try { last = Number(fs.readFileSync(stateFile(secret), 'utf8')); } catch {}
    if (last < step) {
      fs.writeFileSync(stateFile(secret), String(step));
      return totpAt(secret, step);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** API error code from either envelope ({ error: { code } } or { code }). */
export const code = (x) => x?.d?.error?.code ?? x?.d?.code;

export function client(base) {
  return async (m, p, b, t, h = {}) => {
    const r = await fetch(base + p, {
      method: m,
      headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), ...h },
      body: b ? JSON.stringify(b) : undefined,
    });
    const tx = await r.text();
    let d;
    try { d = JSON.parse(tx); } catch { d = tx; }
    return { s: r.status, d, h: Object.fromEntries(r.headers) };
  };
}

export function readOwner(file) {
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (raw.startsWith('{')) return JSON.parse(raw);
  const [email, password] = raw.split('\n');
  return { email, password };
}

/** Password login, completing the TOTP step when the server asks for it. Returns { token, login, verify }. */
export async function loginFull(j, email, password, secret) {
  const login = await j('POST', '/api/v1/auth/login', { email, password });
  if (login.s === 200 && login.d.mfaRequired) {
    if (!secret) return { token: null, login };
    const verify = await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: login.d.challengeToken, code: await freshTotp(secret) });
    return { token: verify.d.accessToken ?? null, login, verify };
  }
  return { token: login.d.accessToken ?? null, login };
}

/** Enrols TOTP on the current session (setup + confirm). Returns { secret, recoveryCodes, setup, confirm }. */
export async function enrolMfa(j, token, password) {
  const setup = await j('POST', '/api/v1/users/me/mfa/totp/setup', { currentPassword: password }, token);
  const secret = setup.d.secretBase32;
  const confirm = await j('POST', '/api/v1/users/me/mfa/totp/confirm', { code: await freshTotp(secret) }, token);
  return { secret, recoveryCodes: confirm.d.recoveryCodes, setup, confirm };
}

export function counter(label) {
  let pass = 0, fail = 0;
  const ok = (n, c, x) => { c ? pass++ : fail++; if (!c) console.log('FAIL ' + n + ' ' + JSON.stringify(x ?? null).slice(0, 300)); };
  const done = () => { console.log(`${label}: ${pass}/${pass + fail}`); if (fail) process.exitCode = 1; };
  return { ok, done };
}
