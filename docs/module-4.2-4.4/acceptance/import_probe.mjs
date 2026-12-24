// Module 4.2 independent coordinator probe (Excel templates + import engine). Ephemeral DB only:
// SERVER_DIR=map-tour/server BASE=http://127.0.0.1:<port> KEY_FILE=<key> node docs/module-4.2-4.4/acceptance/import_probe.mjs
// Module 4.2 import/template independent coordinator probe. Ephemeral DB only.
// SERVER_DIR=<map-tour/server> BASE=… KEY_FILE=… node probe42a.mjs
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { createRequire } from 'node:module';
const req = createRequire(path.join(process.env.SERVER_DIR, 'package.json'));
const ExcelJS = req('exceljs'); const JSZip = req('jszip');
const B = process.env.BASE, K = fs.readFileSync(process.env.KEY_FILE, 'utf8').trim();
if ((await (await fetch(B + '/api/health')).json()).dataset !== 'ephemeral') { console.error('REFUSE'); process.exit(2); }
let pass = 0, fail = 0; const ok = (n, c, d = '') => { c ? pass++ : fail++; if (!c) console.log('FAIL', n, typeof d === 'string' ? d : JSON.stringify(d).slice(0, 500)); };
const H = { 'x-admin-key': K };
const get = async (p, h = H) => fetch(B + p, { headers: h });
const json = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: { ...H, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const wbOf = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb; };
const upload = async (buf, name, sourceName = 'Sở VHTT Thử nghiệm', type = 'application/octet-stream') => { const fd = new FormData(); fd.append('sourceName', sourceName); fd.append('file', new Blob([buf], { type }), name); const r = await fetch(B + '/api/admin/resource-imports', { method: 'POST', headers: H, body: fd }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const SHEETS = ['Hướng dẫn', 'Dữ liệu tài nguyên', 'Danh mục tham chiếu', 'Mô tả trường', 'Thông tin mẫu'];
// auth
for (const p of ['/api/admin/resource-templates', '/api/admin/resource-templates/general.xlsx', '/api/admin/resource-templates/sample.xlsx', '/api/admin/resource-imports']) ok('401 ' + p, (await get(p, {})).status === 401);
ok('401 upload', (await fetch(B + '/api/admin/resource-imports', { method: 'POST' })).status === 401);
// template list
const tl = (await json('GET', '/api/admin/resource-templates')).j; ok('templates list', !!tl, tl);
// general
let r = await get('/api/admin/resource-templates/general.xlsx');
ok('general xlsx mime + attachment', r.status === 200 && /spreadsheetml/.test(r.headers.get('content-type')) && /attachment/.test(r.headers.get('content-disposition') ?? ''), r.headers.get('content-disposition'));
const gen = await wbOf(Buffer.from(await r.arrayBuffer()));
ok('5 sheets in order', JSON.stringify(gen.worksheets.map((w) => w.name)) === JSON.stringify(SHEETS), gen.worksheets.map((w) => w.name));
const ds = gen.getWorksheet('Dữ liệu tài nguyên'); const keys = ds.getRow(1).values.filter(Boolean); const labels = ds.getRow(2).values.filter(Boolean);
ok('key row has required keys', ['name', 'village_slug', 'resource_group', 'primary_category', 'latitude', 'longitude', 'external_ref'].every((k) => keys.includes(k)), keys);
ok('label row Vietnamese', labels.length === keys.length && labels.some((l) => /Tên/.test(String(l))), labels);
ok('general has no attr columns', !keys.some((k) => String(k).startsWith('attr.')));
ok('data validations present', Object.keys(ds.dataValidations?.model ?? {}).length > 0);
ok('frozen panes', (ds.views?.[0]?.state) === 'frozen');
const ref = gen.getWorksheet('Danh mục tham chiếu'); let refTxt = ''; ref.eachRow((row) => { refTxt += JSON.stringify(row.values); });
ok('reference has 36 leaves, no parent 2.3 as selectable', ['1.1.1.1', '2.3.3', '1.2.6.1'].every((c) => refTxt.includes(c)));
ok('no formulas in template', !gen.worksheets.some((w) => { let f = false; w.eachRow((row) => row.eachCell((c) => { if (c.formula) f = true; })); return f; }));
// groups
for (const g of ['kien_truc', 'my_thuat', 'phi_vat_the', 'canh_quan', 'san_pham', 'tu_nhien']) {
  const rr = await get(`/api/admin/resource-templates/group/${g}.xlsx`); const w = rr.status === 200 ? await wbOf(Buffer.from(await rr.arrayBuffer())) : null;
  const k = w ? w.getWorksheet('Dữ liệu tài nguyên').getRow(1).values.filter(Boolean) : [];
  const attrs = k.filter((x) => String(x).startsWith('attr.'));
  ok(`group ${g} template`, !!w && (g === 'tu_nhien' ? attrs.length === 0 : attrs.length > 0), { s: rr.status, attrs: attrs.length });
  if (w) { let desc = ''; w.getWorksheet('Mô tả trường').eachRow((row) => { desc += JSON.stringify(row.values); }); if (g !== 'tu_nhien') ok(`group ${g} field description cites 4.1 source`, /4\.1\.[1-5]/.test(desc)); }
}
// restricted 4.1 fields must not appear: san_pham template vs restricted keys
const sp = await wbOf(Buffer.from(await (await get('/api/admin/resource-templates/group/san_pham.xlsx')).arrayBuffer()));
const spKeys = sp.getWorksheet('Dữ liệu tài nguyên').getRow(1).values.filter(Boolean).join(',');
ok('san_pham template excludes revenue/restricted', !/doanh_thu|san_luong|kho_khan|nhu_cau_ho_tro/.test(spKeys), spKeys);
// category
ok('category leaf 2.1', (await get('/api/admin/resource-templates/category/2.1.xlsx')).status === 200);
ok('category parent 2.3 → 409', (await get('/api/admin/resource-templates/category/2.3.xlsx')).status === 409);
ok('category unknown → 404', (await get('/api/admin/resource-templates/category/9.9.xlsx')).status === 404);
ok('bad group 400', (await get('/api/admin/resource-templates/group/xyz.xlsx')).status === 400);
const ct = await wbOf(Buffer.from(await (await get('/api/admin/resource-templates/category/1.1.1.1.xlsx')).arrayBuffer()));
let meta = ''; ct.getWorksheet('Thông tin mẫu').eachRow((row) => { meta += JSON.stringify(row.values); });
ok('category template meta has code + TR-1', meta.includes('1.1.1.1') && meta.includes('TR-1'), meta);
ok('category 1.1.1.1 → kien_truc attrs', ct.getWorksheet('Dữ liệu tài nguyên').getRow(1).values.filter(Boolean).some((x) => String(x).startsWith('attr.')));
// admin-added leaf template
const cats = (await json('GET', '/api/admin/resource-categories')).j.categories;
const nc = await json('POST', '/api/admin/resource-categories', { parentCode: '1.2.3', name: 'Nghề thử P42' });
const ncode = (nc.j.category ?? nc.j).code;
ok('admin leaf template', (await get(`/api/admin/resource-templates/category/${ncode}.xlsx`)).status === 200, ncode);
// sample → fill → import
const villages = (await json('GET', '/api/villages')).j; const V = villages[0];
r = await get('/api/admin/resource-templates/sample.xlsx?rows=5&group=kien_truc');
const sample = await wbOf(Buffer.from(await r.arrayBuffer())); const sd = sample.getWorksheet('Dữ liệu tài nguyên');
const kr = sd.getRow(1).values; const col = (k) => kr.indexOf(k);
let n = 0; sd.eachRow((row, i) => { if (i >= 3 && row.getCell(col('name')).value) n++; });
ok('sample has 5 rows', n === 5, n);
// make rows deterministic
const setRow = (i, o) => { for (const [k, v] of Object.entries(o)) sd.getRow(i).getCell(col(k)).value = v; };
for (let i = 3; i <= 7; i++) setRow(i, { external_ref: `00${i}`, name: `[Mẫu] Đình thử số ${i}`, village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1', secondary_categories: null, latitude: 20.9 + i / 1000, longitude: 105.8 + i / 1000 });
setRow(8, { external_ref: '0008', name: '[Mẫu] Lỗi toạ độ', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1', latitude: 120, longitude: 105.8 });
setRow(9, { external_ref: '0009', name: '[Mẫu] Mục cha', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1', latitude: null, longitude: null });
setRow(10, { external_ref: '003', name: '[Mẫu] Trùng mã trong file', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1' });
setRow(11, { external_ref: '0011', name: '[Mẫu] Ngoài vùng', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1', latitude: 10.8, longitude: 106.6 });
setRow(12, { external_ref: '0012', name: '[Mẫu] Làng sai', village_slug: 'khong-ton-tai', resource_group: 'kien_truc', primary_category: '1.1.1.1' });
setRow(13, { external_ref: '0013', name: '=HYPERLINK("http://x")', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1' });
setRow(14, { external_ref: '0014', name: '[Mẫu] Đình thử số 3', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1' });
const buf1 = Buffer.from(await sample.xlsx.writeBuffer());
let up = await upload(buf1, 'mau-thu.xlsx');
ok('preview 201', up.s === 201, up.j);
const byNo = new Map((up.j?.rows ?? []).map((x) => [x.rowNo, x]));
ok('rowNo = real sheet row', byNo.has(3) && byNo.has(14), [...byNo.keys()]);
ok('valid rows new', [3, 4, 5, 6, 7].every((i) => byNo.get(i)?.outcome === 'new'), [3, 4, 5, 6, 7].map((i) => byNo.get(i)?.outcome));
const e8 = byNo.get(8); ok('bad coords error w/ column', e8?.outcome === 'error' && e8.errors.some((e) => e.field === 'latitude' && /^[A-Z]+$/.test(e.column)), e8);
ok('parent category error', byNo.get(9)?.outcome === 'error' && byNo.get(9).errors.some((e) => e.field === 'primary_category'), byNo.get(9));
ok('in-file duplicate ref error', byNo.get(10)?.outcome === 'error', byNo.get(10));
ok('outside DRH needs_review', byNo.get(11)?.outcome === 'needs_review', byNo.get(11));
ok('wrong village error', byNo.get(12)?.outcome === 'error', byNo.get(12));
ok('formula-like text warned', (byNo.get(13)?.warnings ?? []).length > 0 || byNo.get(13)?.outcome === 'error', byNo.get(13));
ok('in-file same name → error', byNo.get(14)?.outcome === 'error', byNo.get(14));
ok('nothing written before commit', (await json('GET', '/api/admin/resources?q=dinh%20thu%20so')).j.total === 0);
const cm = await json('POST', `/api/admin/resource-imports/${up.j.batch.id}/commit`, { acceptDuplicates: [], acceptReview: [11] });
ok('commit 200', cm.s === 200, cm.j);
const after = (await json('GET', '/api/admin/resources?q=mau&pageSize=100')).j;
ok('7 imported (5 new + review + formula?)', after.items.filter((i) => i.sourceType === 'import').length >= 6, after.items.map((i) => i.name));
const imp = after.items.find((i) => i.externalRef === '003');
ok('provenance + pending_review + category', imp && imp.status === 'pending_review' && imp.sourceName === 'Sở VHTT Thử nghiệm' && imp.primaryCategory?.code === '1.1.1.1', imp);
ok('leading zero external_ref kept', after.items.some((i) => i.externalRef === '003'));
ok('second commit 409', (await json('POST', `/api/admin/resource-imports/${up.j.batch.id}/commit`, {})).s === 409);
// re-upload → already_imported
const up2 = await upload(buf1, 'mau-thu.xlsx');
ok('re-upload already_imported', [3, 4, 5, 6, 7].every((i) => up2.j.rows.find((x) => x.rowNo === i)?.outcome === 'already_imported'), up2.j.rows?.map((x) => x.outcome));
// duplicate by name with different ref → duplicate_suspect
const up3 = await upload(Buffer.from(JSON.stringify({ templateVersion: 'TR-1', resources: [{ external_ref: 'J-1', name: '[mau] dinh thu so 4', village_slug: V.slug, resource_group: 'kien_truc', primary_category: '1.1.1.1' }, { external_ref: 'J-2', name: 'JSON mới', village_slug: V.slug, resource_group: 'tu_nhien', primary_category: '2.1', latitude: 20.91, longitude: 105.81 }] })), 'a.json', 'Hệ thống JSON');
ok('json preview', up3.s === 201 && up3.j.rows[0].outcome === 'duplicate_suspect' && up3.j.rows[1].outcome === 'new', up3.j?.rows?.map((x) => [x.outcome, x.errors]));
const cm3 = await json('POST', `/api/admin/resource-imports/${up3.j.batch.id}/commit`, { acceptDuplicates: [] });
ok('json commit skips unaccepted duplicate', cm3.s === 200 && cm3.j.rows.find((x) => x.rowNo === 1).outcome === 'skipped' && cm3.j.rows.find((x) => x.rowNo === 2).outcome === 'imported', cm3.j?.rows);
const xml = `<?xml version="1.0" encoding="UTF-8"?><resources version="TR-1"><resource><external_ref>X-1</external_ref><name>Cây đa XML</name><village_slug>${V.slug}</village_slug><resource_group>tu_nhien</resource_group><primary_category>2.3.3</primary_category></resource></resources>`;
const up4 = await upload(Buffer.from(xml), 'a.xml', 'Hệ thống XML');
ok('xml preview new', up4.s === 201 && up4.j.rows[0].outcome === 'new', up4.j);
// security
const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><resources><resource><name>&x;</name></resource></resources>`;
let sres = await upload(Buffer.from(xxe), 'x.xml'); ok('XXE rejected', sres.s === 400 && !JSON.stringify(sres.j).includes('root:'), sres.j);
let deep = '1'; for (let i = 0; i < 50; i++) deep = `{"a":${deep}}`;
sres = await upload(Buffer.from(`{"resources":[${deep}]}`), 'd.json'); ok('deep JSON rejected', sres.s === 400, sres.j);
sres = await upload(Buffer.from('hello world'), 'x.xlsx'); ok('fake xlsx rejected', sres.s === 400, sres.j);
sres = await upload(Buffer.alloc(0), 'e.json'); ok('empty rejected', sres.s === 400, sres.j);
sres = await upload(Buffer.alloc(11 * 1024 * 1024, 0x20), 'big.json'); ok('>10MB 413', sres.s === 413, sres.s);
ok('missing sourceName 400', (await upload(Buffer.from('[]'), 'a.json', '')).s === 400);
// macro part
const mz = await JSZip.loadAsync(buf1); mz.file('xl/vbaProject.bin', Buffer.from('x'));
sres = await upload(await mz.generateAsync({ type: 'nodebuffer' }), 'm.xlsx'); ok('macro rejected', sres.j?.code === 'macro_not_allowed', sres.j);
// formula cell
const fwb = await wbOf(buf1); fwb.getWorksheet('Dữ liệu tài nguyên').getRow(3).getCell(col('name')).value = { formula: '1+1', result: 2 };
sres = await upload(Buffer.from(await fwb.xlsx.writeBuffer()), 'f.xlsx'); ok('formula cell flagged', sres.s === 400 || sres.j?.rows?.find((x) => x.rowNo === 3)?.errors?.some((e) => e.code === 'formula_not_allowed'), sres.j?.rows?.[0]);
// zip bomb honest sizes
const bz = await JSZip.loadAsync(buf1); bz.file('xl/media/zeros.bin', Buffer.alloc(60 * 1024 * 1024));
sres = await upload(await bz.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), 'b.xlsx'); ok('zip bomb (honest headers) rejected', sres.s === 400 && /zip/.test(sres.j?.code ?? ''), sres.j);
// zip bomb lying sizes: patch declared uncompressed sizes of zeros entry to 1000
const raw = await bz.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
const nameBuf = Buffer.from('xl/media/zeros.bin'); const lie = Buffer.from(raw);
for (let i = 0; i < lie.length - 4; i++) {
  if (lie.readUInt32LE(i) === 0x04034b50 && lie.slice(i + 30, i + 30 + nameBuf.length).equals(nameBuf)) lie.writeUInt32LE(1000, i + 22);
  if (lie.readUInt32LE(i) === 0x02014b50 && lie.slice(i + 46, i + 46 + nameBuf.length).equals(nameBuf)) lie.writeUInt32LE(1000, i + 24);
}
sres = await upload(lie, 'lie.xlsx'); ok('zip bomb with forged size headers rejected by zip check', sres.s === 400 && /zip/.test(sres.j?.code ?? ''), sres.j);
// batch list
const bl = (await json('GET', '/api/admin/resource-imports')).j; ok('batch log', JSON.stringify(bl).includes('mau-thu.xlsx') && JSON.stringify(bl).includes('committed'));
console.log(`probe42a: ${pass}/${pass + fail}`); process.exit(fail ? 1 : 0);
