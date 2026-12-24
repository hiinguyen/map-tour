// Claude coordinator — independent API acceptance for Module 4.1 (not part of the code under test).
// CR-01 / AT-41-20 version: records are created and filled through the PUBLIC API (in-session write token); admins only edit submitted records and review.
// Usage: run via `npm --prefix map-tour/server run acceptance` (starts an isolated ephemeral DB).
// NEVER run against `dev:local` persistent — this script refuses any server whose /api/health does not report dataset === 'ephemeral'.
import fs from 'node:fs';
import assert from 'node:assert/strict';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8797';

async function assertEphemeralTarget(base) {
  let res;
  let body = null;
  try {
    res = await fetch(`${base}/api/health`);
    body = await res.json();
  } catch (err) {
    console.error(
      `Từ chối chạy: máy chủ đích không phải cơ sở dữ liệu tạm (ephemeral) — không thể đọc ${base}/api/health (${err instanceof Error ? err.message : String(err)}). ` +
      'Hãy chạy qua: npm --prefix map-tour/server run acceptance',
    );
    process.exit(2);
  }
  if (!res.ok || body?.dataset !== 'ephemeral') {
    const actual = body?.dataset ?? 'không có (production hoặc không phải dev:local --ephemeral)';
    console.error(
      `Từ chối chạy: máy chủ đích không phải cơ sở dữ liệu tạm (ephemeral) ` +
      `(${base}/api/health trả status=${res.status}, dataset=${JSON.stringify(actual)}). ` +
      'Hãy chạy qua: npm --prefix map-tour/server run acceptance',
    );
    process.exit(2);
  }
}
await assertEphemeralTarget(BASE);

const KEY = fs.readFileSync(process.env.KEY_FILE, 'utf8').trim();
const H = { 'x-admin-key': KEY };
const results = [];
const ok = (name, cond, detail = '') => { results.push({ name, pass: !!cond, detail }); if (!cond) console.log('FAIL', name, detail); };

async function api(method, path, body, headers = H) {
  const res = await fetch(BASE + path, {
    method, headers: body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  let json = null; const text = await res.text(); try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}
const PNG = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA6364F8FFBF1E000502027FA6A3A6A10000000049454E44AE426082', 'hex');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const TOK = {}; // record id -> resume token
const T = (id) => ({ 'x-survey-token': TOK[id] });
async function create(formKey, title) {
  const r = await api('POST', '/api/public/surveys', { formKey, villageId, title, contributorName: 'Người nghiệm thu', contributorContact: '0900 000 000', consent: true }, {});
  if (r.status === 201) TOK[r.json.record.id] = r.json.token;
  return { status: r.status, json: r.status === 201 ? r.json.record : r.json };
}
async function upload(id, field, buf, type, name, headers = T(id), scope = 'public') {
  const fd = new FormData(); fd.append('file', new Blob([buf], { type }), name);
  const res = await fetch(`${BASE}/api/${scope}/surveys/${id}/media?field=${encodeURIComponent(field)}`, { method: 'POST', headers, body: fd });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

// --- independent visibility evaluator (written from ARCHITECTURE §3, not copied from app code)
function visibleKeys(form, values) {
  const vis = new Set(); const eff = {};
  for (const s of form.sections) for (const f of s.fields) {
    let v = true; const c = f.visibleWhen;
    if (c) {
      const t = eff[c.field];
      if (t === undefined) v = false;
      else if (c.equals !== undefined) v = typeof c.equals === 'boolean' ? t === c.equals : t?.value === c.equals;
      else if (c.anyOf) v = t?.value !== undefined ? c.anyOf.includes(t.value) : (t?.values ?? []).some((x) => c.anyOf.includes(x));
      else v = false;
    }
    if (v) { vis.add(f.key); if (values[f.key] !== undefined) eff[f.key] = values[f.key]; }
  }
  return vis;
}

function generate(form, variant) {
  const fields = form.sections.flatMap((s) => s.fields);
  const condValues = {}; // targetKey -> [values wanted by dependents]
  for (const f of fields) if (f.visibleWhen) {
    const c = f.visibleWhen; const want = c.equals !== undefined ? c.equals : c.anyOf[0];
    (condValues[c.field] ??= []).push(want);
  }
  const vals = {};
  for (const f of fields) {
    const want = condValues[f.key] ?? [];
    const pick = (arr) => (variant === 0 ? arr[0] : arr[arr.length - 1]);
    switch (f.type) {
      case 'text': vals[f.key] = `Giá trị thử ${f.key}`; break;
      case 'textarea': vals[f.key] = `Mô tả thử cho ${f.key}`; break;
      case 'integer': { const lo = f.min ?? 0; vals[f.key] = f.max !== undefined ? Math.min(lo + 1, f.max) : lo + 1; break; }
      case 'decimal': { const lo = f.min ?? 0; let v = lo + 1.5; if (f.max !== undefined && v > f.max) v = f.max; vals[f.key] = v; break; }
      case 'year': vals[f.key] = Math.min(Math.max(f.min ?? 1000, 1990), f.max ?? 2026); break;
      case 'boolean': vals[f.key] = typeof want[0] === 'boolean' ? (variant === 0 ? want[0] : want[want.length - 1]) : true; break;
      case 'single': {
        let opts = f.options ?? [];
        if (f.optionsFrom) opts = opts.filter((o) => !o.parent || o.parent === vals[f.optionsFrom]?.value);
        if (variant === 0 && f.requiredOnApprove) opts = opts.filter((o) => o.value !== 'khong_ro');
        if (!opts.length) break;
        const wanted = want.filter((w) => opts.some((o) => o.value === w));
        const o = wanted.length ? opts.find((x) => x.value === pick(wanted)) : pick(opts);
        vals[f.key] = o.allowsDetail ? { value: o.value, detail: `Ghi rõ ${f.key}` } : { value: o.value };
        break;
      }
      case 'multi': {
        let opts = f.options ?? [];
        if (f.optionsFrom) opts = opts.filter((o) => o.parent === vals[f.optionsFrom]?.value);
        if (!opts.length) break;
        const values = opts.map((o) => o.value).slice(0, f.maxItems ?? opts.length);
        vals[f.key] = opts.some((o) => o.allowsDetail && values.includes(o.value)) ? { values, detail: `Ghi rõ ${f.key}` } : { values };
        break;
      }
      case 'geo_point': vals[f.key] = { lat: 20.825909, lng: 105.810058 }; break;
      case 'geo_points': vals[f.key] = [{ lat: 20.8261, lng: 105.8101, label: 'Điểm 1' }, { lat: 20.8255, lng: 105.8112 }]; break;
      default: break; // media handled via upload
    }
  }
  return vals;
}

const villages = (await api('GET', '/api/villages', undefined, {})).json;
const villageId = villages[0].id;
const forms = (await api('GET', '/api/public/surveys/forms', undefined, {})).json;
ok('public forms endpoint returns 5 forms without admin key', forms.length === 5, forms.map((f) => f.key).join(','));
ok('admin forms endpoint identical', JSON.stringify((await api('GET', '/api/admin/surveys/forms')).json) === JSON.stringify(forms));
const coverage = {};
const submittedIds = {};

for (const form of forms) {
  const fields = form.sections.flatMap((s) => s.fields);
  const media = fields.filter((f) => f.type === 'images' || f.type === 'documents');
  const nonMedia = fields.filter((f) => !(f.type === 'images' || f.type === 'documents'));
  const seen = new Set();
  for (const variant of [0, 1]) {
    const tag = `${form.code}#${variant}`;
    const created = await create(form.key, `Nghiệm thu Claude ${tag}`);
    ok(`${tag} create 201`, created.status === 201, JSON.stringify(created.json).slice(0, 200));
    const id = created.json.id; let rev = created.json.revision;
    // upload to every media field
    for (const f of media) {
      const isDoc = f.type === 'documents';
      const up = await upload(id, f.key, isDoc ? PDF : PNG, isDoc ? 'application/pdf' : 'image/png', isDoc ? 'minh-chung.pdf' : 'ảnh thử.png');
      ok(`${tag} upload ${f.key}`, up.status === 201, JSON.stringify(up.json).slice(0, 160));
      if (up.status === 201) rev = up.json.revision;
    }
    const vals = generate(form, variant);
    const answers = {}; const restrictedAnswers = {};
    for (const f of nonMedia) if (vals[f.key] !== undefined) (f.restricted ? restrictedAnswers : answers)[f.key] = vals[f.key];
    const put = await api('PUT', `/api/public/surveys/${id}`, { revision: rev, answers, restrictedAnswers }, T(id));
    ok(`${tag} save draft 200`, put.status === 200, JSON.stringify(put.json?.errors ?? put.json).slice(0, 400));
    // "close and reopen": fresh GET
    const got = (await api('GET', `/api/public/surveys/${id}`, undefined, T(id))).json;
    const adm = (await api('GET', `/api/admin/surveys/${id}`)).json;
    ok(`${tag} admin view equals contributor view (answers, restricted, media)`, JSON.stringify([adm.answers, adm.restrictedAnswers, adm.media.map((m) => m.id)]) === JSON.stringify([got.answers, got.restrictedAnswers, got.media.map((m) => m.id)]));
    const vis = visibleKeys(form, vals);
    let mismatches = [];
    for (const f of nonMedia) {
      const bucket = f.restricted ? got.restrictedAnswers : got.answers;
      const other = f.restricted ? got.answers : got.restrictedAnswers;
      if (other[f.key] !== undefined) mismatches.push(`${f.key}: in wrong bucket`);
      if (vis.has(f.key) && vals[f.key] !== undefined) {
        try { assert.deepStrictEqual(bucket[f.key], vals[f.key]); seen.add(f.key); } catch { mismatches.push(`${f.key}: sent ${JSON.stringify(vals[f.key])} got ${JSON.stringify(bucket[f.key])}`); }
      } else if (bucket[f.key] !== undefined) mismatches.push(`${f.key}: hidden but stored`);
    }
    for (const f of media) {
      const bucket = f.restricted ? got.restrictedAnswers : got.answers;
      const items = got.media.filter((m) => m.field === f.key);
      if (items.length !== 1 || !Array.isArray(bucket[f.key]) || bucket[f.key][0] !== items[0].id) mismatches.push(`${f.key}: media not linked`);
      else seen.add(f.key);
    }
    ok(`${tag} reopen: every visible value round-trips, hidden stripped, buckets correct`, mismatches.length === 0, mismatches.slice(0, 6).join(' | '));
    // media bytes round-trip (first image + first doc)
    for (const kind of ['images', 'documents']) {
      const f = media.find((m) => m.type === kind); if (!f) continue;
      const m = got.media.find((x) => x.field === f.key);
      const res = await fetch(`${BASE}/api/public/surveys/${id}/media/${m.id}/file`, { headers: T(id) }); const buf = Buffer.from(await res.arrayBuffer());
      ok(`${tag} file ${f.key} bytes+headers`, res.status === 200 && buf.equals(kind === 'documents' ? PDF : PNG) && res.headers.get('x-content-type-options') === 'nosniff' && /no-store/.test(res.headers.get('cache-control') ?? ''), `${res.status} ${res.headers.get('content-type')}`);
    }
    // edit one value then reload
    const editField = nonMedia.find((f) => f.type === 'text' && !f.restricted && vis.has(f.key));
    if (editField) {
      const a2 = { ...got.answers }; a2[editField.key] = 'Đã sửa lần 2';
      for (const f of media) delete a2[f.key];
      const ra = { ...got.restrictedAnswers }; for (const f of media) delete ra[f.key];
      const p2 = await api('PUT', `/api/public/surveys/${id}`, { revision: got.revision, answers: a2, restrictedAnswers: ra }, T(id));
      const g2 = (await api('GET', `/api/public/surveys/${id}`, undefined, T(id))).json;
      ok(`${tag} edit persists + revision+1 + media kept`, p2.status === 200 && g2.answers[editField.key] === 'Đã sửa lần 2' && g2.revision === got.revision + 1 && g2.media.length === media.length, `${p2.status}`);
      // stale revision conflict
      const p3 = await api('PUT', `/api/public/surveys/${id}`, { revision: got.revision, answers: a2, restrictedAnswers: ra }, T(id));
      ok(`${tag} stale revision → 409 revision_conflict`, p3.status === 409 && p3.json.code === 'revision_conflict');
    }
    if (variant === 0) submittedIds[form.key] = id;
  }
  coverage[form.key] = { fields: fields.length, roundTripped: seen.size, never: fields.filter((f) => !seen.has(f.key)).map((f) => f.key) };
}

// Lifecycle + security on one record per form
for (const form of forms) {
  const id = submittedIds[form.key];
  const fresh = await create(form.key, 'Hồ sơ trống');
  const req = form.sections.flatMap((s) => s.fields).filter((f) => f.requiredOnSubmit).map((f) => f.key);
  const admDraft = await api('PUT', `/api/admin/surveys/${fresh.json.id}`, { revision: fresh.json.revision, answers: {}, restrictedAnswers: {} });
  ok(`${form.code} admin cannot edit a contributor draft → 409`, admDraft.status === 409, `${admDraft.status}`);
  const sub0 = await api('POST', `/api/public/surveys/${fresh.json.id}/submit`, { revision: fresh.json.revision }, T(fresh.json.id));
  if (req.length) ok(`${form.code} submit empty → 422 lists required`, sub0.status === 422 && req.every((k) => sub0.json.errors.some((e) => e.field === k && e.code === 'required')), JSON.stringify(sub0.json).slice(0, 200));
  else ok(`${form.code} submit with no required fields → 200 (none defined, OPEN-05)`, sub0.status === 200, `${sub0.status}`);
  const rec = (await api('GET', `/api/public/surveys/${id}`, undefined, T(id))).json;
  const sub = await api('POST', `/api/public/surveys/${id}/submit`, { revision: rec.revision }, T(id));
  ok(`${form.code} submit filled → 200 submitted`, sub.status === 200 && sub.json.status === 'submitted' && sub.json.submittedAt, `${sub.status} ${JSON.stringify(sub.json).slice(0, 200)}`);
  const lockPut = await api('PUT', `/api/public/surveys/${id}`, { revision: sub.json.revision, answers: {}, restrictedAnswers: {} }, T(id));
  const mediaField = form.sections.flatMap((s) => s.fields).find((f) => f.type === 'images');
  const lockUp = mediaField ? await upload(id, mediaField.key, PNG, 'image/png', 'x.png') : { status: 409 };
  const lockDel = await api('DELETE', `/api/public/surveys/${id}/media/${sub.json.media[0]?.id}`, undefined, T(id));
  const resub = await api('POST', `/api/public/surveys/${id}/submit`, { revision: sub.json.revision }, T(id));
  ok(`${form.code} contributor locked after submit: PUT/upload/delete/resubmit → 409`, lockPut.status === 409 && lockUp.status === 409 && lockDel.status === 409 && resub.status === 409, `${lockPut.status}/${lockUp.status}/${lockDel.status}/${resub.status}`);
  const after = (await api('GET', `/api/admin/surveys/${id}`)).json;
  ok(`${form.code} submitted record unchanged by rejected writes`, after.revision === sub.json.revision && after.media.length === sub.json.media.length);
  // admin edits the submitted record: every value must survive an admin save unchanged except the edited one
  const strip = (o) => { const c = { ...o }; for (const f of form.sections.flatMap((s) => s.fields)) if (f.type === 'images' || f.type === 'documents') delete c[f.key]; return c; };
  const ed = form.sections.flatMap((s) => s.fields).find((f) => f.type === 'text' && !f.restricted && after.answers[f.key] !== undefined);
  const a3 = strip(after.answers); if (ed) a3[ed.key] = 'Quản trị hiệu đính';
  const aput = await api('PUT', `/api/admin/surveys/${id}`, { revision: after.revision, title: after.title + ' (hiệu đính)', answers: a3, restrictedAnswers: strip(after.restrictedAnswers) });
  const a4 = (await api('GET', `/api/admin/surveys/${id}`)).json;
  const same = form.sections.flatMap((s) => s.fields).every((f) => f === ed || JSON.stringify(a4.answers[f.key]) === JSON.stringify(after.answers[f.key]) && JSON.stringify(a4.restrictedAnswers[f.key]) === JSON.stringify(after.restrictedAnswers[f.key]));
  ok(`${form.code} admin edit of submitted: 200, other fields + media unchanged`, aput.status === 200 && same && a4.media.length === after.media.length && (!ed || a4.answers[ed.key] === 'Quản trị hiệu đính'), `${aput.status} ${JSON.stringify(aput.json?.errors ?? '').slice(0, 200)}`);
  ok(`${form.code} snapshot keeps contributor original`, a4.submittedSnapshot && JSON.stringify(a4.submittedSnapshot).includes(after.title) && !JSON.stringify(a4.submittedSnapshot).includes('Quản trị hiệu đính'));
  const stale = await api('PUT', `/api/admin/surveys/${id}`, { revision: after.revision, answers: a3, restrictedAnswers: strip(after.restrictedAnswers) });
  ok(`${form.code} admin stale revision → 409`, stale.status === 409);
  const cat = await api('PUT', `/api/admin/surveys/${id}/categories`, { revision: a4.revision, primary: a4.suggestedCategoryCodes?.[0] ?? '1.1.1.1', secondary: [] });
  const revBeforeReview = cat.json?.revision ?? a4.revision;
  const retBlocked = await api('POST', `/api/admin/surveys/${id}/review`, { revision: revBeforeReview, decision: 'return', note: 'Thử trả lại hồ sơ công khai' });
  const afterBlockedRet = (await api('GET', `/api/admin/surveys/${id}`)).json;
  ok(`${form.code} return on public record → 409 return_disabled_public & status unchanged`, retBlocked.status === 409 && retBlocked.json?.code === 'return_disabled_public' && afterBlockedRet.status === 'submitted' && afterBlockedRet.revision === revBeforeReview, `${retBlocked.status} ${JSON.stringify(retBlocked.json).slice(0, 160)}`);
  const ap = await api('POST', `/api/admin/surveys/${id}/review`, { revision: revBeforeReview, decision: 'approve' });
  ok(`${form.code} approve → approved`, ap.status === 200 && ap.json.status === 'approved', `${ap.status} ${JSON.stringify(ap.json).slice(0, 200)}`);
  const l1 = await api('PUT', `/api/admin/surveys/${id}`, { revision: ap.json.revision, answers: a3, restrictedAnswers: {} });
  const l2 = mediaField ? await upload(id, mediaField.key, PNG, 'image/png', 'x.png', H, 'admin') : { status: 409 };
  const l3 = await api('POST', `/api/admin/surveys/${id}/review`, { revision: ap.json.revision, decision: 'reject', note: 'x' });
  const l4 = await api('PUT', `/api/public/surveys/${id}`, { revision: ap.json.revision, answers: {}, restrictedAnswers: {} }, T(id));
  ok(`${form.code} approved is read-only for admin and contributor`, [l1, l2, l3, l4].every((r) => r.status === 409), [l1, l2, l3, l4].map((r) => r.status).join('/'));
}

// Security probes
const anyId = submittedIds.my_thuat; const rec = (await api('GET', `/api/admin/surveys/${anyId}`)).json; const m0 = rec.media[0];
const otherId = submittedIds.san_pham;
const noKey = {}; const badKey = { 'x-admin-key': 'sai-khoa' };
const endpoints = [['GET', '/api/admin/surveys/forms'], ['GET', '/api/admin/surveys'], ['GET', `/api/admin/surveys/${anyId}`],
  ['PUT', `/api/admin/surveys/${anyId}`], ['POST', `/api/admin/surveys/${anyId}/review`], ['GET', `/api/admin/surveys/${anyId}/link-options`],
  ['GET', m0.url], ['DELETE', `/api/admin/surveys/${anyId}/media/${m0.id}`], ['POST', `/api/admin/surveys/${anyId}/media?field=x`]];
for (const h of [noKey, badKey, T(anyId)]) for (const [m, p] of endpoints) { const r = await api(m, p, m === 'GET' || m === 'DELETE' ? undefined : {}, h); ok(`401 ${h['x-admin-key'] ? 'wrong key' : h['x-survey-token'] ? 'resume token as admin' : 'no key'} ${m} ${p.replace(/[0-9a-f-]{36}/g, ':id')}`, r.status === 401, `${r.status}`); }
ok('admin create endpoint removed', [401, 404, 405].includes((await api('POST', '/api/admin/surveys', { formKey: 'my_thuat', villageId, title: 'x' })).status) && (await api('POST', '/api/admin/surveys', { formKey: 'my_thuat', villageId, title: 'x' })).status !== 201);
const pubEndpoints = [['GET', `/api/public/surveys/${anyId}`], ['PUT', `/api/public/surveys/${anyId}`], ['POST', `/api/public/surveys/${anyId}/submit`],
  ['GET', `/api/public/surveys/${anyId}/media/${m0.id}/file`], ['DELETE', `/api/public/surveys/${anyId}/media/${m0.id}`], ['POST', `/api/public/surveys/${anyId}/media?field=x`]];
for (const [label, h] of [['no token', {}], ['wrong token', { 'x-survey-token': 'sai' }], ['other record token', T(otherId)], ['admin key', H]]) for (const [m, p] of pubEndpoints) { const r = await api(m, p, m === 'GET' || m === 'DELETE' ? undefined : {}, h); ok(`public 404 ${label} ${m} ${p.replace(/[0-9a-f-]{36}/g, ':id')}`, r.status === 404, `${r.status}`); }
ok('token in query string not accepted', (await api('GET', `/api/public/surveys/${anyId}?token=${encodeURIComponent(TOK[anyId])}`, undefined, {})).status === 404);
ok('public GET never exposes token hash, links or other records', !/access_token|token_hash|links/.test(JSON.stringify((await api('GET', `/api/public/surveys/${anyId}`, undefined, T(anyId))).json)));
ok('consent required', (await api('POST', '/api/public/surveys', { formKey: 'my_thuat', villageId, title: 'x', contributorName: 'a', consent: false }, {})).status === 400);
ok('honeypot rejected', (await api('POST', '/api/public/surveys', { formKey: 'my_thuat', villageId, title: 'x', contributorName: 'a', consent: true, website: 'http://spam' }, {})).status === 400);
ok('unknown public path → 404 (not admin 401)', (await api('POST', `/api/public/surveys/${anyId}/review`, {}, {})).status === 404);
ok('POST /api/public/surveys/resume removed → 404', (await api('POST', '/api/public/surveys/resume', { token: TOK[anyId] }, {})).status === 404);
ok('IDOR: media of record A via record B id → 404', (await api('GET', `/api/admin/surveys/${otherId}/media/${m0.id}/file`)).status === 404 && (await api('GET', `/api/public/surveys/${otherId}/media/${m0.id}/file`, undefined, T(otherId))).status === 404);
ok('IDOR: delete media of A via B → 404/409 and file intact', [404, 409].includes((await api('DELETE', `/api/admin/surveys/${otherId}/media/${m0.id}`)).status) && (await fetch(BASE + m0.url, { headers: H })).status === 200);
for (const p of [`/api/uploads/${anyId}/${m0.id}`, `/api/uploads/surveys/${anyId}/${m0.id}`, `/api/uploads/../private-uploads/surveys/${anyId}/${m0.id}`, `/api/uploads/%2e%2e/private-uploads/surveys/${anyId}/${m0.id}`]) {
  const r = await fetch(BASE + p); const rk = await fetch(BASE + p, { headers: H });
  ok(`not served: ${p.replace(/[0-9a-f-]{36}/g, ':id')}`, r.status !== 200 && (rk.status === 404 || rk.status === 400), `${r.status}/${rk.status}`);
}
const draft = (await create('kien_truc', "'; DROP TABLE survey_records; --")).json;
ok('SQLi-looking title stored literally', draft.title === "'; DROP TABLE survey_records; --" && (await api('GET', '/api/admin/surveys')).status === 200);
for (const q of ['?villageId=not-a-uuid', "?formKey=x'or'1'='1", '?status=bogus', "?villageId=' OR 1=1 --"]) { const r = await api('GET', '/api/admin/surveys' + q); ok(`list filter ${q} → 400 (no 500)`, r.status === 400, `${r.status}`); }
const bad = [
  ['out-of-range year', { answers: { co_xep_hang_di_tich: true, nam_xep_hang: 3000 } }],
  ['unknown key', { answers: { khong_ton_tai: 'x' } }],
  ['__proto__ key', '{"revision":REV,"answers":{"__proto__":{"polluted":1}},"restrictedAnswers":{}}'],
  ['restricted in public bucket', { answers: { gioi_tinh_nguoi_cap_thong_tin: 'x' } }],
  ['NUL char', { answers: { ten_cong_trinh: 'a\u0000b' } }],
  ['string as number', { answers: { so_tang: '3' } }],
  ['answers as array', { answers: [] }],
  ['lat 91', { answers: { vi_tri_dia_li: { lat: 91, lng: 105 } } }],
];
for (const [name, body] of bad) {
  const r = typeof body === 'string'
    ? await api('PUT', `/api/public/surveys/${draft.id}`, body.replace('REV', String(draft.revision)), T(draft.id))
    : await api('PUT', `/api/public/surveys/${draft.id}`, { revision: draft.revision, restrictedAnswers: {}, ...body }, T(draft.id));
  ok(`invalid PUT ${name} → 400 with errors`, r.status === 400 && Array.isArray(r.json.errors), `${r.status} ${JSON.stringify(r.json).slice(0, 160)}`);
}
ok('prototype not polluted', ({}).polluted === undefined);
const after = (await api('GET', `/api/public/surveys/${draft.id}`, undefined, T(draft.id))).json; ok('invalid PUTs did not change record', after.revision === draft.revision);
// ~700 KB VALID payload: 4.1.4 multi-point fields with long labels (within limits) must save
const cq = (await create('canh_quan', 'Hồ sơ lớn hợp lệ')).json;
const cqForm = forms.find((f) => f.key === 'canh_quan');
const bigAns = {}; for (const f of cqForm.sections.flatMap((s) => s.fields)) if (f.type === 'geo_points' && !f.visibleWhen)
  bigAns[f.key] = Array.from({ length: 40 }, (_, i) => ({ lat: 20.8 + i / 1e4, lng: 105.8, label: 'Ghi chú vị trí '.repeat(13).slice(0, 200) }));
const bodyLen = JSON.stringify({ revision: cq.revision, answers: bigAns, restrictedAnswers: {} }).length;
const rOk = await api('PUT', `/api/public/surveys/${cq.id}`, { revision: cq.revision, answers: bigAns, restrictedAnswers: {} }, T(cq.id));
ok(`valid large payload (${Math.round(bodyLen / 1024)} KB) → 200`, bodyLen > 100_000 && rOk.status === 200, `${rOk.status} ${JSON.stringify(rOk.json?.errors ?? '').slice(0, 160)}`);
const rBig = await api('PUT', `/api/public/surveys/${draft.id}`, { revision: draft.revision, answers: { ten_cong_trinh: 'x'.repeat(1_100_000) }, restrictedAnswers: {} }, T(draft.id));
ok('body > 1 MB → 413 JSON (not 500)', rBig.status === 413 && typeof rBig.json === 'object', `${rBig.status}`);
const rMal = await api('PUT', `/api/public/surveys/${draft.id}`, '{bad json', T(draft.id));
ok('malformed JSON on survey route → 400', rMal.status === 400, `${rMal.status}`);
const rMal2 = await api('PATCH', '/api/admin/generic/history_stories/00000000-0000-0000-0000-000000000000', '{bad');
ok('malformed JSON on pre-existing admin route → 400', rMal2.status === 400, `${rMal2.status}`);
const rOld = await api('GET', '/api/admin/generic-entities');
ok('pre-existing admin route still 200', rOld.status === 200);
const spoof = await upload(draft.id, 'anh_tong_the_tu_cong_chinh', Buffer.from('<html>not an image</html>'), 'image/png', 'gia.png');
ok('spoofed image (HTML as image/png) → 400', spoof.status === 400, `${spoof.status}`);
const trav = await upload(draft.id, '../../etc', PNG, 'image/png', '../../evil.png');
ok('field path traversal → 400', trav.status === 400, `${trav.status}`);
const svg = await upload(draft.id, 'anh_tong_the_tu_cong_chinh', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/svg+xml', 'x.svg');
ok('SVG upload rejected', svg.status === 400, `${svg.status}`);

console.log('\nCOVERAGE (fields round-tripped through save+reopen):');
for (const [k, v] of Object.entries(coverage)) console.log(`  ${k}: ${v.roundTripped}/${v.fields}` + (v.never.length ? `  never-visible: ${v.never.join(', ')}` : ''));
const fails = results.filter((r) => !r.pass);
console.log(`\nCHECKS: ${results.length - fails.length}/${results.length} PASS`);
fs.writeFileSync(process.env.OUT ?? '/dev/null', JSON.stringify({ results, coverage }, null, 1));
process.exit(fails.length ? 1 : 0);
