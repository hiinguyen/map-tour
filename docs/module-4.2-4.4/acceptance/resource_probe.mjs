// Module 4.4 independent coordinator probe (resource registry API). Ephemeral DB only:
// BASE=http://127.0.0.1:<port> KEY_FILE=<key> node docs/module-4.2-4.4/acceptance/resource_probe.mjs  (start with dev:local --ephemeral)
// Module 4.4 independent coordinator probe (resource registry API). Ephemeral DB only.
import fs from 'node:fs';
const B = process.env.BASE, K = fs.readFileSync(process.env.KEY_FILE, 'utf8').trim();
const health = await (await fetch(B + '/api/health')).json();
if (health.dataset !== 'ephemeral') { console.error('REFUSE: not ephemeral'); process.exit(2); }
const A = { 'x-admin-key': K, 'content-type': 'application/json' };
let pass = 0, fail = 0; const ok = (n, c, d = '') => { c ? pass++ : fail++; if (!c) console.log('FAIL', n, typeof d === 'string' ? d : JSON.stringify(d).slice(0, 400)); };
const api = async (m, p, b, h = A) => { const r = await fetch(B + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j, h: r.headers }; };
const R = '/api/admin/resources';
// auth on every route
const fake = '00000000-0000-0000-0000-000000000000';
for (const [m, p] of [['GET', R], ['GET', R + '/unregistered'], ['GET', R + '/duplicates?name=x'], ['POST', R], ['POST', R + '/register'], ['GET', `${R}/${fake}`], ['PATCH', `${R}/${fake}`], ['POST', `${R}/${fake}/status`], ['PUT', `${R}/${fake}/categories`], ['POST', `${R}/${fake}/surveys`], ['DELETE', `${R}/${fake}/surveys/${fake}`], ['POST', `${R}/${fake}/media`], ['DELETE', `${R}/${fake}/media/${fake}`], ['PUT', `${R}/${fake}/cover`], ['GET', `${R}/${fake}/events`]])
  ok(`401 ${m} ${p}`, (await api(m, p, m === 'GET' ? null : {}, { 'content-type': 'application/json' })).s === 401);
ok('no DELETE resource', [404, 405].includes((await api('DELETE', `${R}/${fake}`)).s));
const villages = (await api('GET', '/api/villages', null, {})).j; const V = villages[0], V2 = villages[1];
ok('empty registry at start', (await api('GET', R)).j.total === 0);
// unregistered
let un = (await api('GET', `${R}/unregistered?pageSize=100`)).j;
ok('unregistered lists existing entities', un.items.length > 0 && un.total >= 20, un.total);
const types = new Set(un.items.map((i) => i.entityType)); ok('unregistered covers several entity types', types.size >= 3, [...types]);
const sitesBefore = JSON.stringify((await api('GET', `/api/villages/${V.slug}/sites`, null, {})).j);
const siteU = (await api('GET', `${R}/unregistered?entityType=site&village=${V.slug}&pageSize=100`)).j.items[0];
ok('site unregistered of village V', !!siteU && siteU.villageId === V.id, siteU);
let reg = await api('POST', R + '/register', { entityType: 'site', entityId: siteU.entityId, resourceGroup: siteU.suggestedResourceGroup ?? 'kien_truc' });
ok('register site 201', reg.s === 201 && reg.j.linkedEntity?.id === siteU.entityId && reg.j.sourceType === 'linked_entity', reg.j);
const r1 = reg.j;
ok('code TN-######', /^TN-\d{6}$/.test(r1.code), r1.code);
ok('effective name from site, no override', r1.name === siteU.name && r1.overrides.length === 0, r1);
ok('double register 409', (await api('POST', R + '/register', { entityType: 'site', entityId: siteU.entityId, resourceGroup: 'kien_truc' })).j?.code === 'entity_already_registered');
ok('register unknown entity 404', (await api('POST', R + '/register', { entityType: 'site', entityId: fake, resourceGroup: 'kien_truc' })).s === 404);
// override + clear, site unchanged
let p = await api('PATCH', `${R}/${r1.id}`, { revision: r1.revision, name: 'Tên chỉnh riêng Đình Thử', positionLat: 20.9, positionLng: 105.8 });
ok('override name+position', p.s === 200 && p.j.name === 'Tên chỉnh riêng Đình Thử' && p.j.overrides.includes('name') && p.j.overrides.includes('position'), p.j);
ok('public sites unchanged after override', JSON.stringify((await api('GET', `/api/villages/${V.slug}/sites`, null, {})).j) === sitesBefore);
ok('stale revision 409', (await api('PATCH', `${R}/${r1.id}`, { revision: r1.revision, name: 'x' })).j?.code === 'revision_conflict');
p = await api('PATCH', `${R}/${r1.id}`, { revision: p.j.revision, clear: ['name'] });
ok('clear name → back to entity', p.s === 200 && p.j.name === siteU.name && !p.j.overrides.includes('name'), p.j);
// manual create
let c = await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien', name: 'Đầm sen Thử Nghiệm', shortDescription: 'Đầm sen mùa hè', positionLat: 20.95, positionLng: 105.85, sourceName: 'Probe', externalRef: '00123' });
ok('create manual 201 draft', c.s === 201 && c.j.status === 'draft' && c.j.sourceType === 'manual' && c.j.externalRef === '00123', c.j);
const r2 = c.j;
ok('nature tu_nhien w/o category', r2.nature === 'nature');
ok('tu_nhien attributes rejected', (await api('PATCH', `${R}/${r2.id}`, { revision: r2.revision, attributes: { ten: 'x' } })).s === 400);
ok('create bad coords 400', (await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien', name: 'X', positionLat: 95, positionLng: 105 })).s === 400);
ok('create half coords 400', (await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien', name: 'X', positionLat: 20 })).s === 400);
ok('create no name 400', (await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien' })).s === 400);
ok('create bad group 400', (await api('POST', R, { villageId: V.id, resourceGroup: 'xx', name: 'X' })).s === 400);
ok('duplicate external_ref 409', (await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien', name: 'Khác', sourceName: 'Probe', externalRef: '00123' })).s === 409);
// duplicates
let d = await api('POST', R, { villageId: V.id, resourceGroup: 'tu_nhien', name: 'dam sen  thu nghiem' });
ok('same-name dup warning', d.s === 201 && d.j.duplicateWarnings.some((w) => w.id === r2.id && w.reasons.includes('same_name')), d.j.duplicateWarnings);
let dn = (await api('GET', `${R}/duplicates?name=${encodeURIComponent('Khác hẳn')}&village=${V.id}&lat=20.95005&lng=105.85005`)).j;
ok('nearby dup by distance', JSON.stringify(dn).includes(r2.id), dn);
// search / filters
let l = (await api('GET', `${R}?q=dam%20sen`)).j; ok('diacritic-free search', l.items.some((i) => i.id === r2.id), l.total);
ok('search by code', (await api('GET', `${R}?q=${r2.code.toLowerCase()}`)).j.items.some((i) => i.id === r2.id));
ok('filter village', (await api('GET', `${R}?village=${V2.slug}`)).j.total === 0);
ok('filter group', (await api('GET', `${R}?group=tu_nhien`)).j.items.every((i) => i.resourceGroup === 'tu_nhien'));
ok('filter nature', (await api('GET', `${R}?nature=nature`)).j.items.every((i) => i.nature === 'nature'));
ok('bad sort 400', (await api('GET', `${R}?sort=drop`)).s === 400);
ok('pageSize cap', (await api('GET', `${R}?pageSize=1000`)).s === 400 || (await api('GET', `${R}?pageSize=1000`)).j.pageSize <= 100);
l = (await api('GET', `${R}?pageSize=1&page=2`)).j; ok('pagination', l.items.length === 1 && l.page === 2 && l.total >= 3, l);
// categories
let cur = (await api('GET', `${R}/${r2.id}`)).j;
ok('parent category rejected', (await api('PUT', `${R}/${r2.id}/categories`, { revision: cur.revision, primary: '2.3', secondary: [] })).s === 400);
let cat = await api('PUT', `${R}/${r2.id}/categories`, { revision: cur.revision, primary: '2.3.1', secondary: ['2.1'] });
ok('assign leaf categories', cat.s === 200 && cat.j.primaryCategory?.code === '2.3.1', cat.j);
ok('branch filter 2.3 includes', (await api('GET', `${R}?category=2.3`)).j.items.some((i) => i.id === r2.id));
ok('branch filter 1 excludes', !(await api('GET', `${R}?category=1`)).j.items.some((i) => i.id === r2.id));
ok('too many secondary', (await api('PUT', `${R}/${r2.id}/categories`, { revision: cat.j.revision, primary: '2.3.1', secondary: ['2.1', '2.2', '2.3.2', '2.3.3'] })).s === 400);
// inactive category not newly assignable
const catNode = (await api('GET', '/api/admin/resource-categories')).j.categories.find((x) => x.code === '2.3.3');
await api('POST', '/api/admin/resource-categories/2.3.3/deactivate', { revision: catNode.revision });
ok('inactive category new assignment 400', (await api('PUT', `${R}/${r2.id}/categories`, { revision: cat.j.revision, primary: '2.3.3', secondary: [] })).j?.code === 'category_not_selectable');
// status lifecycle
cur = (await api('GET', `${R}/${r2.id}`)).j;
let st = await api('POST', `${R}/${r2.id}/status`, { action: 'verify', revision: cur.revision }); ok('draft→verify invalid', st.s === 409, st.j);
st = await api('POST', `${R}/${r2.id}/status`, { action: 'submit', revision: cur.revision }); ok('submit', st.s === 200 && st.j.status === 'pending_review', st.j);
st = await api('POST', `${R}/${r2.id}/status`, { action: 'verify', revision: st.j.revision }); ok('verify', st.s === 200 && st.j.status === 'verified', st.j);
ok('no published status anywhere', !JSON.stringify(st.j).includes('published'));
p = await api('PATCH', `${R}/${r2.id}`, { revision: st.j.revision, shortDescription: 'Sửa sau khi xác minh' }); ok('edit verified → pending_review', p.j?.status === 'pending_review', p.j);
ok('archive needs reason', (await api('POST', `${R}/${r2.id}/status`, { action: 'archive', revision: p.j.revision })).s === 400);
st = await api('POST', `${R}/${r2.id}/status`, { action: 'archive', reason: 'Trùng hồ sơ', revision: p.j.revision }); ok('archive', st.j?.status === 'archived' && st.j.archivedFromStatus === 'pending_review', st.j);
ok('archived blocks edit', (await api('PATCH', `${R}/${r2.id}`, { revision: st.j.revision, name: 'y' })).s === 409);
st = await api('POST', `${R}/${r2.id}/status`, { action: 'restore', revision: st.j.revision }); ok('restore to previous', st.j?.status === 'pending_review', st.j);
// verify requirements: resource without category
const r3 = d.j; const s3 = await api('POST', `${R}/${r3.id}/status`, { action: 'submit', revision: r3.revision });
ok('verify needs primary category', (await api('POST', `${R}/${r3.id}/status`, { action: 'verify', revision: s3.j.revision })).j?.code === 'verify_requirements');
// survey link: non-approved survey rejected
const sv = await api('POST', '/api/public/surveys', { formKey: 'canh_quan', villageId: V.id, title: 'P44', contributorName: 'Probe44', contributorContact: '0900 000 000', consent: true }, { 'content-type': 'application/json' });
const sl = await api('POST', `${R}/${r1.id}/surveys`, { surveyId: sv.j.record.id });
ok('draft survey not linkable', sl.s === 400 && sl.j.code === 'survey_not_linkable', sl.j);
// media: upload a PNG then check it's not publicly reachable
const png = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA6364F8FF0F00010401FF8A1F6E3D0000000049454E44AE426082', 'hex');
const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
const up = await fetch(`${B}${R}/${r2.id}/media`, { method: 'POST', headers: { 'x-admin-key': K }, body: fd }); const upj = await up.json();
ok('upload png 201', up.status === 201, upj);
const det = (await api('GET', `${R}/${r2.id}`)).j; const m = det.media?.[0];
ok('media listed', !!m, det.media);
if (m) { const f = await fetch(B + m.url, { headers: { 'x-admin-key': K } }); const buf = Buffer.from(await f.arrayBuffer()); ok('media file via admin route equals upload', f.status === 200 && buf.equals(png) && f.headers.get('x-content-type-options') === 'nosniff', f.status);
  ok('media file route 401 without key', (await fetch(B + m.url)).status === 401);
  const pub = await fetch(B + '/api/uploads/resources/' + m.id + '.png'); ok('resource media NOT publicly reachable without admin key', pub.status === 401 || pub.status === 403 || pub.status === 404, `${pub.status} ${m.url}`); }
const fd2 = new FormData(); fd2.append('file', new Blob([png], { type: 'application/pdf' }), 'a.pdf');
ok('png as pdf rejected', (await fetch(`${B}${R}/${r2.id}/media`, { method: 'POST', headers: { 'x-admin-key': K }, body: fd2 })).status === 400);
// events
const ev = (await api('GET', `${R}/${r2.id}/events`)).j; const evs = ev.events ?? ev.items ?? ev;
ok('events recorded', Array.isArray(evs) && evs.length >= 6 && evs.every((e) => e.actor === 'admin'), ev);
// register each entity type
for (const t of ['heritage_building', 'decorative_art', 'intangible', 'craft_product']) {
  const u = (await api('GET', `${R}/unregistered?entityType=${t}&pageSize=1`)).j.items[0];
  if (!u) { ok(`have ${t}`, false); continue; }
  const rr = await api('POST', R + '/register', { entityType: t, entityId: u.entityId });
  ok(`register ${t}`, rr.s === 201 && rr.j.linkedEntity?.type === t && rr.j.name === u.name, rr.j);
}
ok('registered entity no longer unregistered', !(await api('GET', `${R}/unregistered?entityType=site&village=${V.slug}&pageSize=100`)).j.items.some((i) => i.entityId === siteU.entityId));
ok('error has no stack', !JSON.stringify((await api('GET', `${R}/not-a-uuid`)).j ?? {}).includes('at '));
console.log(`probe44: ${pass}/${pass + fail}`); process.exit(fail ? 1 : 0);
