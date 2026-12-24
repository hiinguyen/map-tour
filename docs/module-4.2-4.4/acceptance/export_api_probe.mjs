// Module 4.2 independent coordinator probe (Excel export + public API v1 + API catalog). Ephemeral DB only:
// SERVER_DIR=map-tour/server BASE=http://127.0.0.1:<port> KEY_FILE=<key> node docs/module-4.2-4.4/acceptance/export_api_probe.mjs
// Module 4.2 export + public API v1 + API catalog independent coordinator probe. Ephemeral DB only.
// SERVER_DIR=<map-tour/server> BASE=… KEY_FILE=… node probe42b.mjs
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const req = createRequire(path.join(process.env.SERVER_DIR, 'package.json')); const ExcelJS = req('exceljs');
const B = process.env.BASE, K = fs.readFileSync(process.env.KEY_FILE, 'utf8').trim();
if ((await (await fetch(B + '/api/health')).json()).dataset !== 'ephemeral') { console.error('REFUSE'); process.exit(2); }
let pass = 0, fail = 0; const ok = (n, c, d = '') => { c ? pass++ : fail++; if (!c) console.log('FAIL', n, typeof d === 'string' ? d : JSON.stringify(d).slice(0, 500)); };
const H = { 'x-admin-key': K };
const api = async (m, p, b, h = { ...H, 'content-type': 'application/json' }) => { const r = await fetch(B + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); let j = null; const t = await r.text(); try { j = JSON.parse(t); } catch {} return { s: r.status, j, t, h: r.headers }; };
const wbOf = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
const V = (await api('GET', '/api/villages', null, {})).j; const v0 = V[0], v1 = V[1];
// seed resources via admin API (fixtures owned by the probe)
const mk = async (o) => (await api('POST', '/api/admin/resources', o)).j;
const a = await mk({ villageId: v0.id, resourceGroup: 'kien_truc', name: '=CMD("calc")', externalRef: '000777', sourceName: 'P42B', positionLat: 20.9123456, positionLng: 105.8123456, shortDescription: '+SUM(A1)' });
const b = await mk({ villageId: v0.id, resourceGroup: 'tu_nhien', name: 'Cây đa cổ thụ P42B', sourceName: 'P42B', externalRef: 'B-2' });
const c = await mk({ villageId: v1.id, resourceGroup: 'san_pham', name: 'Sản phẩm P42B', sourceName: 'P42B', externalRef: 'C-3' });
let cur = (await api('GET', `/api/admin/resources/${b.id}`)).j; await api('PUT', `/api/admin/resources/${b.id}/categories`, { revision: cur.revision, primary: '2.3.3', secondary: [] });
cur = (await api('GET', `/api/admin/resources/${a.id}`)).j; await api('PUT', `/api/admin/resources/${a.id}/categories`, { revision: cur.revision, primary: '1.1.1.1', secondary: [] });
const exp = async (qs) => { const r = await fetch(`${B}/api/admin/resource-exports.xlsx${qs}`, { headers: H }); return { r, wb: r.status === 200 ? await wbOf(Buffer.from(await r.arrayBuffer())) : null }; };
ok('export 401', (await fetch(`${B}/api/admin/resource-exports.xlsx`)).status === 401);
let { r, wb } = await exp('');
ok('export xlsx 200 attachment', r.status === 200 && /spreadsheetml/.test(r.headers.get('content-type')) && /attachment/.test(r.headers.get('content-disposition') ?? ''), r.status);
ok('export sheets', wb && ['Tài nguyên', 'Điều kiện xuất', 'Danh mục'].every((n) => wb.getWorksheet(n)), wb?.worksheets.map((w) => w.name));
const rowsOf = (w) => { const ws = w.getWorksheet('Tài nguyên'); let hdr = null, hr = 0; const out = []; ws.eachRow((row, i) => { const vals = row.values.slice(1).map((x) => (x && typeof x === 'object' && 'richText' in x) ? x.richText.map((t) => t.text).join('') : x); if (!hdr && vals.includes('Mã tài nguyên') ) { hdr = vals; hr = i; } else if (hdr) out.push(Object.fromEntries(hdr.map((h, k) => [h, vals[k]]))); }); return { hdr, rows: out, ws, hr }; };
let { hdr, rows, ws, hr } = rowsOf(wb);
ok('header has Vietnamese columns', hdr && ['Mã tài nguyên', 'Tên tài nguyên', 'Làng', 'Trạng thái'].every((h) => hdr.includes(h)), hdr);
ok('export contains 3 fixtures', ['=CMD', 'Cây đa', 'Sản phẩm P42B'].every((s) => rows.some((x) => String(x['Tên tài nguyên'] ?? '').includes(s.replace('=CMD', 'CMD')))), rows.map((x) => x['Tên tài nguyên']));
const ra = rows.find((x) => String(x['Tên tài nguyên'] ?? '').includes('CMD'));
ok('formula guard on name', ra && String(ra['Tên tài nguyên']).startsWith("'"), ra?.['Tên tài nguyên']);
ok('no formula cells', (() => { let f = false; wb.worksheets.forEach((w) => w.eachRow((row) => row.eachCell((cell) => { if (cell.formula || cell.type === ExcelJS.ValueType.Formula) f = true; }))); return !f; })());
const refKey = Object.keys(ra ?? {}).find((k) => /tham chiếu/i.test(k)); ok('leading zero external ref as text', ra && ra[refKey] === '000777', [refKey, ra?.[refKey]]);
const latKey = hdr.find((h) => /Vĩ độ/.test(h)); ok('lat value matches DB', ra && Math.abs(Number(ra[latKey]) - 20.9123456) < 1e-6, ra?.[latKey]);
const updKey = hdr.find((h) => /Cập nhật/.test(h)); ok('updated is a real Date', ra && ra[updKey] instanceof Date, typeof ra?.[updKey]);
const apiUpd = new Date((await api('GET', `/api/admin/resources/${a.id}`)).j.updatedAt); const vn = new Date(apiUpd.getTime() + 7 * 3600e3);
ok('Excel date shown in Vietnam local time (UTC+7)', ra && Math.abs(ra[updKey].getTime() - vn.getTime()) < 2000, [ra?.[updKey], apiUpd.toISOString()]);
ok('autofilter + freeze', !!ws.autoFilter && ws.views?.[0]?.state === 'frozen');
({ wb } = await exp(`?village=${v1.slug}`)); ({ rows } = rowsOf(wb)); ok('filter village', rows.length >= 1 && rows.every((x) => x['Làng'] === v1.name), rows.map((x) => x['Làng']));
({ wb } = await exp('?group=tu_nhien')); ({ rows } = rowsOf(wb)); ok('filter group', rows.length >= 1 && rows.every((x) => /tự nhiên/i.test(JSON.stringify(x))), rows.length);
({ wb } = await exp('?category=2.3')); ({ rows } = rowsOf(wb)); ok('filter branch', rows.length === 1 && String(rows[0]['Tên tài nguyên']).includes('Cây đa'), rows.map((x) => x['Tên tài nguyên']));
({ wb } = await exp('?q=cay%20da')); ({ rows } = rowsOf(wb)); ok('filter q (no diacritics)', rows.length === 1, rows.length);
({ wb } = await exp('?group=kien_truc')); ok('group export has specialised columns', rowsOf(wb).hdr.length > 20, rowsOf(wb).hdr.length);
let cond = ''; wb.getWorksheet('Điều kiện xuất').eachRow((row) => { cond += JSON.stringify(row.values); }); ok('conditions sheet records filter', /kien_truc|kiến trúc/i.test(cond), cond.slice(0, 200));
ok('bad filter 400', (await fetch(`${B}/api/admin/resource-exports.xlsx?status=xx`, { headers: H })).status === 400);
// sensitive data never exported: seed marker in craft_products_internal is not reachable via API; check text of full export
({ wb } = await exp('')); let all = ''; wb.worksheets.forEach((w) => w.eachRow((row) => { all += JSON.stringify(row.values); }));
ok('no contributor/internal fields in export', !/contributor|average_revenue_per_year\b|average_revenue|0900 000 000|access_token/i.test(all));
// ===== public v1 =====
let x = await api('GET', '/api/v1', null, {}); ok('v1 meta', x.s === 200 && x.j, x.t.slice(0, 200));
ok('v1 CORS *', (await fetch(B + '/api/v1/villages', { headers: { Origin: 'https://partner.example' } })).headers.get('access-control-allow-origin') === '*');
x = await api('GET', '/api/v1/villages', null, {}); ok('v1 villages paged', x.s === 200 && Array.isArray(x.j.items) && x.j.total === V.length && x.j.page === 1, x.j);
ok('v1 villages same ids as public', JSON.stringify(x.j.items.map((i) => i.id).sort()) === JSON.stringify(V.map((i) => i.id).sort()));
ok('v1 village by slug', (await api('GET', `/api/v1/villages/${v0.slug}`, null, {})).j?.slug === v0.slug);
ok('v1 unknown village 404 envelope', (await api('GET', '/api/v1/villages/khong-co', null, {})).j?.error?.code === 'not_found');
const legacy = (await api('GET', `/api/villages/${v0.slug}/sites`, null, {})).j;
x = await api('GET', `/api/v1/villages/${v0.slug}/sites?pageSize=100`, null, {});
ok('v1 sites parity with public map payload', x.s === 200 && x.j.total === legacy.length && legacy.every((s) => { const m = x.j.items.find((i) => i.id === s.id); return m && m.name === s.name && JSON.stringify(m.position) === JSON.stringify(s.position) && m.category === s.category; }), { v1: x.j?.total, legacy: legacy.length });
ok('v1 sites have updatedAt + villageSlug', x.j.items.every((i) => i.updatedAt && i.villageSlug === v0.slug));
x = await api('GET', '/api/v1/sites?pageSize=2&page=2', null, {}); ok('v1 sites paging', x.s === 200 && x.j.items.length === 2 && x.j.page === 2, x.j);
ok('v1 pageSize > 100 → 400', (await api('GET', '/api/v1/sites?pageSize=101', null, {})).j?.error?.code === 'invalid_parameter');
ok('v1 page=0 → 400', (await api('GET', '/api/v1/sites?page=0', null, {})).s === 400);
ok('v1 bad updatedSince → 400', (await api('GET', '/api/v1/sites?updatedSince=hom-qua', null, {})).s === 400);
ok('v1 updatedSince future → empty', (await api('GET', '/api/v1/sites?updatedSince=2999-01-01T00:00:00Z', null, {})).j?.total === 0);
ok('v1 bad sort → 400', (await api('GET', '/api/v1/sites?sort=password', null, {})).s === 400);
const sid = legacy[0].id; ok('v1 site by id', (await api('GET', `/api/v1/sites/${sid}`, null, {})).j?.id === sid);
ok('v1 site not uuid → 404/400 envelope', !!(await api('GET', '/api/v1/sites/abc', null, {})).j?.error);
x = await api('GET', '/api/v1/resource-categories', null, {}); ok('v1 categories 49+', x.s === 200 && x.j.total >= 49, x.t.slice(0, 200));
ok('v1 categories no usage counts', !/usageCount|branchUsageCount/.test(x.t));
x = await api('GET', '/api/v1/resource-categories/tree', null, {}); ok('v1 tree 2 roots', x.s === 200 && JSON.stringify(x.j).includes('Tài nguyên du lịch tự nhiên'), x.t.slice(0, 200));
ok('v1 resources BLOCKED (404)', (await api('GET', '/api/v1/resources', null, {})).s === 404);
ok('v1 POST not allowed', [404, 405].includes((await api('POST', '/api/v1/villages', {}, { 'content-type': 'application/json' })).s));
ok('v1 never leaks registry/survey', !/TN-0|P42B|tourism_resources|contributor/.test((await api('GET', '/api/v1/sites?pageSize=100', null, {})).t));
ok('v1 X-Request-Id', !!(await fetch(B + '/api/v1/villages')).headers.get('x-request-id'));
ok('v1 no stack in errors', !/at .*\.ts|node_modules/.test((await api('GET', '/api/v1/sites?page=-1', null, {})).t));
// ===== catalog =====
ok('catalog 401', (await fetch(B + '/api/admin/api-catalog.xlsx')).status === 401 && (await fetch(B + '/api/admin/openapi.json')).status === 401);
const cr = await fetch(B + '/api/admin/api-catalog.xlsx', { headers: H }); const cw = await wbOf(Buffer.from(await cr.arrayBuffer()));
const cs = cw.worksheets.find((w) => { let has = false; w.eachRow((row) => { if (row.values.includes('Mã API')) has = true; }); return has; });
let ch = null; const centries = []; cs.eachRow((row) => { const v = row.values.slice(1); if (!ch && v.includes('Mã API')) ch = v; else if (ch && v[1]) centries.push(Object.fromEntries(ch.map((h, k) => [h, v[k]]))); });
const COLS = ['STT', 'Mã API', 'Nhóm chức năng', 'Tên API', 'Mục đích sử dụng', 'HTTP Method', 'Endpoint', 'Đối tượng sử dụng', 'Yêu cầu xác thực', 'Tham số đầu vào', 'Dữ liệu trả về', 'Mã phản hồi HTTP', 'Điều kiện lọc/phân trang', 'Ví dụ request'];
ok('catalog 17 columns', ch && ch.length === 17 && COLS.every((c, i) => ch[i] === c) && /Mức độ sẵn sàng/.test(ch[15]) && /Ghi chú/.test(ch[16]), ch);
const rd = ch.find((h) => /sẵn sàng/.test(h));
ok('catalog has LIVE + BLOCKED + PLANNED', ['LIVE', 'BLOCKED', 'PLANNED'].every((s) => centries.some((e) => String(e[rd]).includes(s))), [...new Set(centries.map((e) => e[rd]))]);
ok('catalog /api/v1/resources BLOCKED', centries.some((e) => /\/api\/v1\/resources/.test(e['Endpoint']) && /BLOCKED|PLANNED/.test(e[rd])));
ok('catalog no secrets', !/[0-9a-f]{32,}/i.test(JSON.stringify(centries)) && !JSON.stringify(centries).includes(K));
const oa = (await api('GET', '/api/admin/openapi.json')).j; ok('openapi 3.0.x', /^3\.0\./.test(oa?.openapi ?? ''), oa?.openapi);
// every LIVE catalog endpoint answers (not 404) — probe GET ones without params
const live = centries.filter((e) => /LIVE/.test(e[rd]) && e['HTTP Method'] === 'GET' && !/:/.test(e['Endpoint']) && /^\/api\//.test(e['Endpoint']));
for (const e of live) { const s = (await fetch(B + e['Endpoint'], { headers: H })).status; ok(`LIVE ${e['Endpoint']} reachable`, s !== 404 && s < 500, s); }
ok('openapi paths ⊆ LIVE/PARTIAL', Object.keys(oa.paths ?? {}).every((p) => !/\/api\/v1\/resources/.test(p)));
console.log(`probe42b: ${pass}/${pass + fail}`); process.exit(fail ? 1 : 0);
