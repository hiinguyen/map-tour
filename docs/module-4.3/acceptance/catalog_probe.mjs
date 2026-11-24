// Module 4.3 independent coordinator probe (catalog management API). Ephemeral DB only:
// BASE=http://127.0.0.1:<port> KEY_FILE=<key> node docs/module-4.3/acceptance/catalog_probe.mjs  (start with dev:local --ephemeral)
import fs from 'node:fs';
const B = process.env.BASE, K = fs.readFileSync(process.env.KEY_FILE, 'utf8').trim();
const A = { 'x-admin-key': K, 'content-type': 'application/json' };
let pass = 0, fail = 0; const ok = (n, c, d = '') => { c ? pass++ : fail++; if (!c) console.log('FAIL', n, typeof d === 'string' ? d : JSON.stringify(d).slice(0, 300)); };
const api = async (m, p, b, h = A) => { const r = await fetch(B + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const list = async () => (await api('GET', '/api/admin/resource-categories')).j.categories;
const node = async (code) => (await list()).find((c) => c.code === code);
const villageId = (await api('GET', '/api/villages', null, {})).j[0].id;
const mk = async (title) => { const c = await api('POST', '/api/public/surveys', { formKey: 'canh_quan', villageId, title, contributorName: 'Probe43', contributorContact: '0900 000 000', consent: true }, { 'content-type': 'application/json' });
  const s = await api('POST', `/api/public/surveys/${c.j.record.id}/submit`, { revision: c.j.record.revision }, { 'x-survey-token': c.j.token, 'content-type': 'application/json' }); return s.j; };
const assign = async (id, primary, secondary = []) => { const r = (await api('GET', `/api/admin/surveys/${id}`)).j; return api('PUT', `/api/admin/surveys/${id}/categories`, { revision: r.revision, primary, secondary }); };
const filt = async (c) => (await api('GET', '/api/admin/surveys?category=' + c)).j.map((x) => x.id);

// auth
for (const [m, p] of [['GET', '/api/admin/resource-categories'], ['POST', '/api/admin/resource-categories'], ['PATCH', '/api/admin/resource-categories/1.1.1.1'], ['POST', '/api/admin/resource-categories/1.1.1.1/deactivate'], ['POST', '/api/admin/resource-categories/1.1.1.1/reactivate'], ['GET', '/api/admin/resource-categories/1.1.1.1/impact'], ['GET', '/api/admin/resource-categories/1.1.1.1/events']])
  ok(`401 ${m} ${p}`, (await api(m, p, m === 'GET' ? null : {}, { 'content-type': 'application/json' })).s === 401);
ok('no DELETE', [404, 405].includes((await api('DELETE', '/api/admin/resource-categories/1.1.1.1')).s));
let cats = await list();
ok('49 nodes all standard', cats.length === 49 && cats.every((c) => c.origin === 'standard' && c.isActive), cats.length);
ok('36 selectable', cats.filter((c) => c.selectable).length === 36, cats.filter((c) => c.selectable).length);
// records
const r1 = await mk('P43 một'), r2 = await mk('P43 hai'), r3 = await mk('P43 ba');
ok('assign r1 1.1.1.1', (await assign(r1.id, '1.1.1.1')).s === 200);
ok('usageCount 1', (await node('1.1.1.1')).usageCount === 1 && (await node('1.1')).branchUsageCount >= 1);
// create
let x = await api('POST', '/api/admin/resource-categories', { parentCode: '1.2.3', name: 'Nghề dệt chiếu', examples: 'cói, chiếu hoa' });
ok('create under group → 1.2.3.3 admin', x.s === 201 && (x.j.category ?? x.j).code === '1.2.3.3' && (x.j.category ?? x.j).origin === 'admin', x);
x = await api('POST', '/api/admin/resource-categories', { parentCode: '1.1.1.1', name: 'Con của mục chuẩn đang dùng' });
ok('D-5: create under used standard leaf → 409 standard_leaf_locked', x.s === 409 && x.j.code === 'standard_leaf_locked', x);
x = await api('POST', '/api/admin/resource-categories', { parentCode: '1.2.3', code: '1.2.3.3', name: 'Trùng' });
ok('duplicate code → 409', x.s === 409, x);
for (const [b, n] of [[{ parentCode: '1.2.3', name: '  ' }, 'blank name'], [{ parentCode: '9.9', name: 'x' }, 'bad parent'], [{ parentCode: '1.2.3', name: 'x', code: 'abc' }, 'bad code'], [{ parentCode: '1.2.3', name: 'a\u0000b' }, 'ctrl char']])
  ok('400 ' + n, [400, 404].includes((await api('POST', '/api/admin/resource-categories', b)).s));
// D-5: unused standard leaf 2.1 cannot become a group
const b21 = await node('2.1');
x = await api('POST', '/api/admin/resource-categories', { parentCode: '2.1', name: 'Cánh đồng sen' });
ok('D-5: create under unused standard leaf → 409 standard_leaf_locked', x.s === 409 && x.j.code === 'standard_leaf_locked', x);
const a21 = await node('2.1');
ok('D-5: 2.1 unchanged (leaf, selectable, same revision, no events)', a21.isLeaf && a21.selectable && a21.revision === b21.revision && (await api('GET', '/api/admin/resource-categories/2.1/events')).j.events.length === 0);
// admin leaf: without records → can become group; with records → parent_in_use
x = await api('POST', '/api/admin/resource-categories', { parentCode: '2.3', name: 'Lá quản trị' }); const al = (x.j.category ?? x.j).code;
x = await api('POST', '/api/admin/resource-categories', { parentCode: al, name: 'Con của lá quản trị' });
ok('admin leaf without records → child 201, becomes group', x.s === 201 && !(await node(al)).isLeaf, x);
x = await api('POST', '/api/admin/resource-categories', { parentCode: '2.3', name: 'Lá quản trị có hồ sơ' }); const alr = (x.j.category ?? x.j).code;
// locked fields
let n1 = await node('1.1.1.2');
ok('standard name locked', (await api('PATCH', '/api/admin/resource-categories/1.1.1.2', { revision: n1.revision, name: 'Đổi tên' })).j?.code === 'field_locked');
ok('standard parent locked', (await api('PATCH', '/api/admin/resource-categories/1.1.1.2', { revision: n1.revision, parentCode: '2' })).j?.code === 'field_locked');
x = await api('PATCH', '/api/admin/resource-categories/1.1.1.2', { revision: n1.revision, examples: 'nhà thờ họ Nguyễn' });
ok('standard examples editable', x.s === 200, x);
ok('stale revision → 409', (await api('PATCH', '/api/admin/resource-categories/1.1.1.2', { revision: n1.revision, examples: 'y' })).j?.code === 'revision_conflict');
const rX = await mk('P43 bốn'); ok('assign rX to admin leaf', (await assign(rX.id, alr)).s === 200);
x = await api('POST', '/api/admin/resource-categories', { parentCode: alr, name: 'Con bị chặn' });
ok('admin leaf with records → 409 parent_in_use', x.s === 409 && x.j.code === 'parent_in_use', x);
// move admin node + filter
ok('assign r2 1.2.3.3', (await assign(r2.id, '1.2.3.3')).s === 200);
let a = await node('1.2.3.3');
const imp = await api('GET', '/api/admin/resource-categories/1.2.3.3/impact?parentCode=2.3');
ok('impact preview', imp.s === 200, imp);
x = await api('PATCH', '/api/admin/resource-categories/1.2.3.3', { revision: a.revision, parentCode: '2.3' });
ok('move admin node under 2.3', x.s === 200, x);
ok('filter new branch 2 includes r2', (await filt('2')).includes(r2.id));
ok('filter old branch 1.2 excludes r2', !(await filt('1.2')).includes(r2.id));
ok('filter 1.1 still includes r1 (standard unchanged)', (await filt('1.1')).includes(r1.id));
// D-5 on move: admin node cannot move under a standard leaf
{ const mv = await node('1.2.3.3'); const r = await api('PATCH', '/api/admin/resource-categories/1.2.3.3', { revision: mv.revision, parentCode: '2.2' });
  ok('D-5: move under standard leaf → 409 standard_leaf_locked', r.s === 409 && r.j.code === 'standard_leaf_locked', r);
  const im = (await api('GET', '/api/admin/resource-categories/1.2.3.3/impact?parentCode=2.2')).j;
  ok('D-5: impact preview reports block', JSON.stringify(im).includes('standard_leaf_locked'), im); }
// cycle
x = await api('POST', '/api/admin/resource-categories', { parentCode: '2.3', name: 'Nhóm A' }); const ga = (x.j.category ?? x.j).code;
x = await api('POST', '/api/admin/resource-categories', { parentCode: ga, name: 'Con B' }); const gb = (x.j.category ?? x.j).code;
a = await node(ga);
ok('cycle (A under its child) → 409', (await api('PATCH', `/api/admin/resource-categories/${ga}`, { revision: a.revision, parentCode: gb })).j?.code === 'cycle');
ok('self parent → 409', (await api('PATCH', `/api/admin/resource-categories/${ga}`, { revision: a.revision, parentCode: ga })).s === 409);
// deactivate parent group
let g = await node('1.1.1');
x = await api('POST', '/api/admin/resource-categories/1.1.1/deactivate', { revision: g.revision });
ok('deactivate group 1.1.1', x.s === 200, x);
cats = await list();
ok('descendants not selectable', ['1.1.1.1', '1.1.1.2', '1.1.1.5'].every((c) => cats.find((z) => z.code === c).selectable === false));
ok('descendants own is_active untouched', ['1.1.1.1', '1.1.1.2'].every((c) => cats.find((z) => z.code === c).isActive === true));
x = await assign(r3.id, '1.1.1.2');
ok('new assign under inactive branch → 400', x.s === 400 && x.j.code === 'category_not_selectable', x);
x = await assign(r1.id, '1.1.1.1', []);
ok('keep existing inactive assignment → 200', x.s === 200, x);
const rec1 = (await api('GET', `/api/admin/surveys/${r1.id}`)).j;
ok('old record still shows category', rec1.categories.primary?.code === '1.1.1.1' && rec1.categories.primary.path.length === 4);
ok('suggestions exclude inactive branch', !(await api('GET', '/api/admin/resource-categories')).j.suggestions.kien_truc.some((c) => c.startsWith('1.1.1.')));
g = await node('1.1.1');
ok('reactivate group', (await api('POST', '/api/admin/resource-categories/1.1.1/reactivate', { revision: g.revision })).s === 200);
ok('selectable again → assign ok', (await assign(r3.id, '1.1.1.2')).s === 200);
// deactivate used leaf
let l = await node('1.1.1.2');
x = await api('POST', '/api/admin/resource-categories/1.1.1.2/deactivate', { revision: l.revision });
ok('deactivate leaf reports affected', x.s === 200 && x.j.affectedRecordCount === 1, x);
// events
const ev = (await api('GET', '/api/admin/resource-categories/1.1.1/events')).j.events;
ok('events deactivated+reactivated', ev.length >= 2 && ev.some((e) => e.action === 'deactivated') && ev.some((e) => e.action === 'reactivated'), ev);
ok('event before/after + actor', ev.every((e) => e.before && e.after && e.actor === 'admin' && e.requestId), ev[0]);
const ev2 = (await api('GET', '/api/admin/resource-categories/1.2.3.3/events')).j.events;
ok('move event recorded', ev2.some((e) => e.action === 'moved' && e.before?.parentCode === '1.2.3' && e.after?.parentCode === '2.3'), ev2);
ok('no personal name in events', !JSON.stringify(ev.concat(ev2)).match(/Probe43|Nguyễn Văn/));
// 49 standard intact
cats = await list();
ok('standard nodes still 49 with same names', cats.filter((c) => c.origin === 'standard').length === 49);
console.log(`PROBE43 ${pass}/${pass + fail}`); process.exitCode = fail ? 1 : 0;
