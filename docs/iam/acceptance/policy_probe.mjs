// p4 — Coordinator's independent probe for the 2026-11-30 policy closure (IAM-OI-02, IAM-OI-04, AD-02, AD-03, OI-11, OI-05).
// BASE_POLICY: normal throw-away server. BASE_SESSION: second server with AUTH_ADMIN_IDLE_SECONDS=130 AUTH_ADMIN_ABSOLUTE_SECONDS=200 (idle must exceed activity interval + the 60 s activity-write throttle).
import { PW, code, client, counter, enrolMfa, freshTotp, loginFull, readOwner, totpAt } from './lib.mjs';

const B = process.env.BASE_POLICY;
const j = client(B);
const { ok, done } = counter('p4');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Wait until `ms` of WALL-CLOCK time have passed since `t0` (timers can drift from Date.now() while the host clock is being slewed).
const waitUntil = async (t0, ms) => { while (Date.now() - t0 < ms) await sleep(Math.min(1000, ms - (Date.now() - t0))); };
const OW = readOwner(process.env.OWNER_FILE_POLICY);
const reg = async (n, extra = {}) => {
  const e = `${n}.${Date.now()}${Math.floor(Math.random() * 1e6)}@example.test`;
  const r = await j('POST', '/api/v1/auth/register', { accountType: 'tourist', email: e, password: PW, fullName: 'Người ' + n, ...extra });
  const t = (await loginFull(j, e, PW)).token;
  const me = await j('GET', '/api/v1/users/me', null, t);
  return { e, t, id: me.d.user?.id, reg: r };
};
const strip = (h) => Object.keys(h).filter((k) => !['date', 'x-correlation-id', 'etag'].includes(k)).sort().map((k) => k + '=' + (k === 'set-cookie' ? 'SET' : h[k])).join('|');

// ---------- Owner login + MFA (IAM-OI-04) ----------
let lo = await j('POST', '/api/v1/auth/login', { email: OW.email, password: OW.password });
ok('owner password step ⇒ mfaRequired, no token, no cookie', lo.s === 200 && lo.d.mfaRequired && !lo.d.accessToken && !lo.h['set-cookie'], lo);
let bad = await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: lo.d.challengeToken, code: '000000' });
ok('wrong TOTP ⇒ 401 invalid_mfa_code', bad.s === 401 && code(bad) === 'invalid_mfa_code', bad);
const goodCode = await freshTotp(OW.totpSecret);
let v = await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: lo.d.challengeToken, code: goodCode });
ok('correct TOTP on same challenge ⇒ 200 tokens', v.s === 200 && !!v.d.accessToken, v);
const O = v.d.accessToken;
ok('challenge cannot be reused', (await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: lo.d.challengeToken, code: goodCode })).s === 401);
lo = await j('POST', '/api/v1/auth/login', { email: OW.email, password: OW.password });
const replay = await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: lo.d.challengeToken, code: goodCode });
ok('replayed TOTP (same 30 s step) on a new challenge ⇒ 401', replay.s === 401, replay);
ok('forged challenge token ⇒ 401', (await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: 'x'.repeat(43), code: totpAt(OW.totpSecret, Math.floor(Date.now() / 30000)) })).s === 401);
const mfaStatus = await j('GET', '/api/v1/users/me/mfa', null, O);
ok('MFA status never returns the secret', mfaStatus.s === 200 && !JSON.stringify(mfaStatus.d).includes(OW.totpSecret), mfaStatus.d);

// ---------- IAM-OI-02 registration without enumeration ----------
const fresh = `fresh.${Date.now()}@example.test`;
const r1 = await j('POST', '/api/v1/auth/register', { accountType: 'tourist', email: fresh, password: PW, fullName: 'Khách Mới' });
const r2 = await j('POST', '/api/v1/auth/register', { accountType: 'tourist', email: OW.email.toUpperCase(), password: 'Mat-Khau-Ke-Tan-Cong!9', fullName: 'Kẻ Thử' });
ok('register new vs existing: same status 202', r1.s === 202 && r2.s === 202, [r1.s, r2.s]);
ok('register new vs existing: byte-identical body', JSON.stringify(r1.d) === JSON.stringify(r2.d), [r1.d, r2.d]);
ok('register new vs existing: same headers, no Set-Cookie', strip(r1.h) === strip(r2.h) && !r1.h['set-cookie'], [strip(r1.h), strip(r2.h)]);
ok('register response has no token', !r1.d.accessToken && !r2.d.accessToken);
ok('attacker password does not open the existing account', (await j('POST', '/api/v1/auth/login', { email: OW.email, password: 'Mat-Khau-Ke-Tan-Cong!9' })).s === 401);
ok('existing Owner still logs in with own password + TOTP', !!(await loginFull(j, OW.email, OW.password, OW.totpSecret)).token);
ok('new account can log in after 202', !!(await loginFull(j, fresh, PW)).token);
ok('invalid email still rejected 400', (await j('POST', '/api/v1/auth/register', { accountType: 'tourist', email: 'khong-hop-le', password: PW, fullName: 'X' })).s === 400);
const cfg = await j('GET', '/api/v1/auth/config');
ok('auth config: mfaRequiredForAdmins, no secrets', cfg.s === 200 && cfg.d.mfaRequiredForAdmins === true && !/key|secret|pem/i.test(JSON.stringify(Object.values(cfg.d))), cfg.d);

// ---------- OI-05: no first-Owner takeover over HTTP ----------
const tk = await reg('takeover');
ok('tourist cannot grant itself OWNER', (await j('POST', `/api/v1/users/${tk.id}/admin-grants`, { profileCode: 'OWNER', scopeType: 'global', reason: 'chiếm quyền' }, tk.t)).s === 403);
ok('register cannot request admin account type', (await j('POST', '/api/v1/auth/register', { accountType: 'admin', email: `adm.${Date.now()}@example.test`, password: PW, fullName: 'X' })).s === 400);

// ---------- admins: grant ⇒ MFA enrolment required ----------
const villages = (await j('GET', '/api/villages')).d;
const vA = villages[0], vB = villages[1];
const ed = await reg('editor'), md = await reg('moderator'), mdB = await reg('modB');
await j('POST', `/api/v1/users/${ed.id}/admin-grants`, { profileCode: 'DATA_EDITOR', scopeType: 'global', reason: 'biên tập' }, O);
await j('POST', `/api/v1/users/${md.id}/admin-grants`, { profileCode: 'CONTENT_MODERATOR', scopeType: 'global', reason: 'kiểm duyệt' }, O);
await j('POST', `/api/v1/users/${mdB.id}/admin-grants`, { profileCode: 'CONTENT_MODERATOR', scopeType: 'village', villageIds: [vB.id], reason: 'kiểm duyệt làng B' }, O);
let x = await j('GET', '/api/admin/resources', null, ed.t);
ok('admin grant without MFA ⇒ 403 mfa_enrollment_required on /api/admin', x.s === 403 && code(x) === 'mfa_enrollment_required', x);
ok('…and own profile still works', (await j('GET', '/api/v1/users/me', null, ed.t)).s === 200);
for (const a of [ed, md, mdB]) { const en = await enrolMfa(j, a.t, PW); a.secret = en.secret; a.codes = en.recoveryCodes; }
ok('after enrolment the same session is usable', (await j('GET', '/api/admin/resources', null, ed.t)).s === 200);
ok('MFA setup requires the current password', (await j('POST', '/api/v1/users/me/mfa/totp/setup', { currentPassword: 'sai-mat-khau-123' }, tk.t)).s >= 400);
ok('privileged user cannot disable MFA', (await j('POST', '/api/v1/users/me/mfa/disable', { currentPassword: PW, code: await freshTotp(ed.secret) }, ed.t)).s === 409);
// recovery code single use
let rl = await j('POST', '/api/v1/auth/login', { email: md.e, password: PW });
let rv = await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: rl.d.challengeToken, recoveryCode: md.codes[0] });
ok('recovery code login ⇒ 200', rv.s === 200 && !!rv.d.accessToken, rv);
rl = await j('POST', '/api/v1/auth/login', { email: md.e, password: PW });
ok('recovery code is single-use', (await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: rl.d.challengeToken, recoveryCode: md.codes[0] })).s === 401);

// ---------- AD-02 contribution editing ----------
const c = await j('POST', '/api/public/surveys', { formKey: 'canh_quan', villageId: vA.id, title: 'P4 phiếu', contributorName: 'Người Góp', contributorContact: '0912 345 678', consent: true });
await j('POST', `/api/public/surveys/${c.d.record.id}/submit`, { revision: c.d.record.revision }, null, { 'x-survey-token': c.d.token });
const sid = c.d.record.id;
const rec = (await j('GET', `/api/admin/surveys/${sid}`, null, ed.t));
ok('DATA_EDITOR can view contribution', rec.s === 200, rec);
x = await j('PUT', `/api/admin/surveys/${sid}`, { revision: rec.d.revision, title: 'Editor sửa' }, ed.t);
ok('AD-02 DATA_EDITOR cannot edit submitted contribution (403)', x.s === 403, x);
x = await j('PUT', `/api/admin/surveys/${sid}`, { revision: rec.d.revision, title: 'Moderator hiệu đính' }, mdB.t);
ok('AD-02 moderator scoped to another village ⇒ 404', x.s === 404, x);
x = await j('PUT', `/api/admin/surveys/${sid}`, { revision: rec.d.revision, title: 'Moderator hiệu đính' }, md.t);
ok('AD-02 CONTENT_MODERATOR can edit before approval', x.s === 200, x);
const au = await j('GET', `/api/v1/audit-events?targetId=${sid}`, null, O);
ok('AD-02 edit is audited with the verified moderator', au.s === 200 && JSON.stringify(au.d).includes(md.id), au.d);

// ---------- AD-03 export ----------
ok('AD-03 DATA_EDITOR can export', (await j('GET', '/api/admin/resource-exports.xlsx', null, ed.t)).s === 200);
ok('AD-03 CONTENT_MODERATOR cannot export', (await j('GET', '/api/admin/resource-exports.xlsx', null, md.t)).s === 403);

// ---------- OI-11 government officer jurisdiction ----------
const m1 = await reg('hoA'), m2 = await reg('hoB'), g = await reg('gov'), g0 = await reg('gov0'), g2 = await reg('gov2');
const tA = (await j('POST', '/api/v1/tenants', { kind: 'merchant', name: 'Hộ Gốm Làng A', villageSlug: vA.slug, contactPhone: '0987 654 321', contactEmail: 'lienhe.a@example.test' }, m1.t)).d;
const tB = (await j('POST', '/api/v1/tenants', { kind: 'merchant', name: 'Hộ Mây Làng B', villageSlug: vB.slug }, m2.t)).d;
const tAid = tA.tenant?.id ?? tA.id, tBid = tB.tenant?.id ?? tB.id;
for (const t of [tAid, tBid]) await j('POST', `/api/v1/tenants/${t}/decision`, { decision: 'approve', note: 'Đủ điều kiện' }, O);
x = await j('POST', `/api/v1/users/${g.id}/roles`, { role: 'ROLE_GOV_OFFICER', villageIds: [vA.id] }, O);
ok('GOV assignment without reason ⇒ 400', x.s === 400, x);
await j('POST', `/api/v1/users/${g.id}/roles`, { role: 'ROLE_GOV_OFFICER', villageIds: [vA.id], reason: 'Phân công địa bàn A' }, O);
await j('POST', `/api/v1/users/${g0.id}/roles`, { role: 'ROLE_GOV_OFFICER', reason: 'Chưa có địa bàn' }, O);
await j('POST', `/api/v1/users/${g2.id}/roles`, { role: 'ROLE_GOV_OFFICER', villageIds: [vA.id, vB.id], reason: 'Phân công hai địa bàn' }, O);
const jr2 = await j('GET', '/api/v1/gov/jurisdiction', null, g2.t);
ok('multi-village jurisdiction persisted (both villages)', jr2.s === 200 && jr2.d.villages?.length === 2, jr2.d);
let gl = await j('GET', '/api/v1/gov/tenants', null, g.t);
const glS = JSON.stringify(gl.d);
ok('GOV sees tenant in own village', gl.s === 200 && glS.includes(tAid), gl.d);
ok('GOV does not see tenant outside jurisdiction', !glS.includes(tBid));
ok('GOV tenant DTO has no contact data', !glS.includes('0987') && !glS.includes('lienhe.a') && !/contact/i.test(glS), gl.d);
ok('GOV tenant detail outside jurisdiction ⇒ 404', (await j('GET', `/api/v1/gov/tenants/${tBid}`, null, g.t)).s === 404);
ok('GOV filter on foreign village ⇒ 403 out_of_scope', code(await j('GET', `/api/v1/gov/tenants?villageId=${vB.id}`, null, g.t)) === 'out_of_scope');
gl = await j('GET', '/api/v1/gov/tenants', null, g.t, { 'x-user-roles': 'ROLE_ADMIN', 'x-tenant-id': tBid, 'x-user-id': O });
ok('forged gateway headers do not widen GOV scope', gl.s === 200 && !JSON.stringify(gl.d).includes(tBid));
ok('GOV without jurisdiction ⇒ 403 no_jurisdiction (public data only)', code(await j('GET', '/api/v1/gov/tenants', null, g0.t)) === 'no_jurisdiction');
ok('non-GOV (tourist) ⇒ 403 on /gov', (await j('GET', '/api/v1/gov/tenants', null, tk.t)).s === 403);
ok('GOV has no /api/admin access', (await j('GET', '/api/admin/resources', null, g2.t)).s === 403);
ok('GOV cannot export resources', (await j('GET', '/api/admin/resource-exports.xlsx', null, g2.t)).s === 403);
await j('PUT', `/api/v1/users/${g.id}/roles/ROLE_GOV_OFFICER/jurisdiction`, { villageIds: [], reason: 'Gỡ phân công' }, O);
ok('jurisdiction removal effective on next request', code(await j('GET', '/api/v1/gov/tenants', null, g.t)) === 'no_jurisdiction');

// ---------- mid-session grant needs a fresh MFA login; Owner reset of MFA ----------
await j('POST', `/api/v1/users/${ed.id}/admin-grants`, { profileCode: 'CONTENT_MODERATOR', scopeType: 'global', reason: 'thêm quyền duyệt' }, O);
const r0 = (await j('GET', `/api/admin/surveys/${sid}`, null, md.t)).d;
x = await j('POST', `/api/admin/surveys/${sid}/review`, { revision: r0.revision, decision: 'approve', note: 'Đạt' }, ed.t);
ok('grant added mid-session is NOT effective on the old session', x.s === 403, x);
const ed2 = (await loginFull(j, ed.e, PW, ed.secret)).token;
x = await j('POST', `/api/admin/surveys/${sid}/review`, { revision: r0.revision, decision: 'approve', note: 'Đạt' }, ed2);
ok('…but effective after a fresh MFA-verified login (passes authorization; reaches 4.1 business validation)', ![401, 403].includes(x.s) && code(x) !== 'mfa_reauth_required', x);
ok('admin cannot reset own MFA', (await j('POST', `/api/v1/users/${ed.id}/mfa/reset`, { reason: 'tự đặt lại' }, ed2)).s === 403);
x = await j('POST', `/api/v1/users/${ed.id}/mfa/reset`, { reason: 'Mất điện thoại' }, O);
ok('Owner resets another admin MFA', x.s === 200, x);
ok('reset revokes the target sessions', (await j('GET', '/api/v1/users/me', null, ed2)).s === 401);
const after = await loginFull(j, ed.e, PW, ed.secret);
ok('after reset: password login, no challenge, admin blocked until re-enrolment', !after.login.d.mfaRequired && code(await j('GET', '/api/admin/resources', null, after.token)) === 'mfa_enrollment_required', after.login.d);

// ---------- server-enforced admin session lifetime (idle 130 s / absolute 200 s on BASE_SESSION) ----------
const js = client(process.env.BASE_SESSION);
const OS = readOwner(process.env.OWNER_FILE_SESSION);
const tEmail = `sess.${Date.now()}@example.test`;
await js('POST', '/api/v1/auth/register', { accountType: 'tourist', email: tEmail, password: PW, fullName: 'Khách Phiên' });
const idleTok = (await loginFull(js, OS.email, OS.password, OS.totpSecret)).token; const tIdle = Date.now();
const tourTok = (await loginFull(js, tEmail, PW)).token;
ok('session server: owner login ok', !!idleTok && !!tourTok);
await waitUntil(tIdle, 140000);
x = await js('GET', '/api/v1/users', null, idleTok);
ok('idle admin session ⇒ 401 session_expired although the access token is still valid', x.s === 401 && code(x) === 'session_expired', x);
ok('tourist session unaffected by admin idle timeout', (await js('GET', '/api/v1/users/me', null, tourTok)).s === 200);
const absTok = (await loginFull(js, OS.email, OS.password, OS.totpSecret)).token; const tAbs = Date.now();
let alive = true;
for (let i = 0; i < 9; i++) { await sleep(20000); if ((await js('GET', '/api/v1/users', null, absTok)).s !== 200) alive = false; }
ok('activity keeps admin session alive inside the window', alive);
await waitUntil(tAbs, 215000);
x = await js('GET', '/api/v1/users', null, absTok);
ok('absolute limit reached ⇒ 401 session_expired despite activity', x.s === 401 && code(x) === 'session_expired', x);

// ---------- /auth/mfa/verify per-IP rate limit ----------
let limited = false;
for (let i = 0; i < 60 && !limited; i++) if ((await j('POST', '/api/v1/auth/mfa/verify', { challengeToken: 'y'.repeat(43), code: '123456' })).s === 429) limited = true;
ok('/auth/mfa/verify is rate limited per IP (429)', limited);
done();
