// CR-02 category probe (independent coordinator check). Self-contained: every run creates its own
// fixture records through the public API, so it can be re-run any number of times on the same DB.
// Usage: run via `npm --prefix map-tour/server run acceptance` (starts an isolated ephemeral DB).
// NEVER run against `dev:local` persistent — this script refuses any server whose /api/health does not report dataset === 'ephemeral'.
// EXPECT_RETURN=blocked (default, AT-41-22: public records cannot be returned) | allowed (pre-AT-41-22).
import fs from 'node:fs';
const B=process.env.BASE??'http://127.0.0.1:8787';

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
await assertEphemeralTarget(B);

const K=fs.readFileSync(process.argv[2]??process.env.KEY_FILE,'utf8').trim();
const A={'x-admin-key':K,'content-type':'application/json'};
let pass=0,fail=0; const ok=(n,c,d='')=>{c?pass++:fail++; if(!c) console.log('FAIL',n,d)};
const api=async(m,p,b,h=A)=>{const r=await fetch(B+p,{method:m,headers:h,body:b?JSON.stringify(b):undefined});let j=null;try{j=await r.json()}catch{};return {s:r.status,j}};
// v2: self-contained fixtures — every run creates its own records via the public API (idempotent, order-independent).
const EXPECT_RETURN=process.env.EXPECT_RETURN??'blocked'; // 'blocked' after AT-41-22, 'allowed' before
const villageId=(await api('GET','/api/villages',null,{})).j[0].id; const RUN=Date.now().toString(36);
const mk=async(formKey,submit=true)=>{ const c=await api('POST','/api/public/surveys',{formKey,villageId,title:`Probe ${RUN} ${formKey}`,contributorName:'Probe',contributorContact:'0900 000 000',consent:true},{'content-type':'application/json'});
  if(c.s!==201) throw new Error('fixture create '+c.s+JSON.stringify(c.j)); const id=c.j.record.id; const tok={'x-survey-token':c.j.token,'content-type':'application/json'};
  if(!submit) return {id,revision:c.j.record.revision};
  const s=await api('POST',`/api/public/surveys/${id}/submit`,{revision:c.j.record.revision},tok); if(s.s!==200) throw new Error('fixture submit '+s.s+JSON.stringify(s.j)); return s.j; };
const sub=[await mk('canh_quan'), await mk('canh_quan'), await mk('canh_quan')]; const draft=await mk('canh_quan',false); const pvt=await mk('phi_vat_the');
ok('no key → 401', (await api('GET','/api/admin/resource-categories',null,{})).s===401);
const rc=(await api('GET','/api/admin/resource-categories')).j;
ok('49 nodes', rc.categories.length===49); ok('36 leaves', rc.categories.filter(c=>c.isLeaf).length===36);
ok('suggestions 5 forms', Object.keys(rc.suggestions).sort().join()==='canh_quan,kien_truc,my_thuat,phi_vat_the,san_pham');
ok('phi_vat_the suggests 20', rc.suggestions.phi_vat_the.length===20, rc.suggestions.phi_vat_the.length);
const leaves=new Set(rc.categories.filter(c=>c.isLeaf).map(c=>c.code));
ok('suggestions all leaves', Object.values(rc.suggestions).flat().every(c=>leaves.has(c)));
const r=sub[0]; let rec=(await api('GET',`/api/admin/surveys/${r.id}`)).j;
ok('record has categories null', rec.categories.primary===null && rec.categories.secondary.length===0);
ok('suggested on record', Array.isArray(rec.suggestedCategoryCodes) && rec.suggestedCategoryCodes.length>0);
// approve without primary
let x=await api('POST',`/api/admin/surveys/${r.id}/review`,{revision:rec.revision,decision:'approve'});
ok('approve w/o primary 422', x.s===422 && x.j.code==='category_required', JSON.stringify(x));
ok('status unchanged', (await api('GET',`/api/admin/surveys/${r.id}`)).j.status==='submitted');
const bad=[[{primary:'1.1'},'non-leaf'],[{primary:'9.9'},'unknown'],[{primary:'1.1.1.1',secondary:['1.1.1.1']},'dup primary'],[{primary:'1.1.1.1',secondary:['2.1','2.1']},'dup sec'],[{primary:'1.1.1.1',secondary:['2.1','2.2','2.3.1','2.3.2']},'>3'],[{primary:null,secondary:['2.1']},'sec w/o primary'],[{primary:5},'type'],[{primary:'1.1.1.1',secondary:'2.1'},'sec type'],[{primary:"1'; DROP TABLE x;--"},'inject']];
for (const [b,n] of bad){ x=await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:rec.revision,...b}); ok('400 '+n, x.s===400, x.s+JSON.stringify(x.j).slice(0,150)); }
ok('no revision → 400', (await api('PUT',`/api/admin/surveys/${r.id}/categories`,{primary:'2.1'})).s===400);
ok('stale → 409', (await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:rec.revision-1,primary:'2.1'})).s===409);
ok('draft → 409', (await api('PUT',`/api/admin/surveys/${draft.id}/categories`,{revision:draft.revision,primary:'2.1'})).s===409);
ok('bad uuid → 404', (await api('PUT',`/api/admin/surveys/abc/categories`,{revision:1,primary:'2.1'})).s===404);
const before=(await api('GET',`/api/admin/surveys/${r.id}`)).j; const evN=before.events.length;
x=await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:before.revision,primary:'1.1.1.5',secondary:['2.3.3','2.1']});
ok('set ok', x.s===200 && x.j.categories.primary.code==='1.1.1.5' && x.j.revision===before.revision+1, JSON.stringify(x.j?.categories));
ok('secondary ordered', x.j.categories.secondary.map(c=>c.code).join()==='2.1,2.3.3');
ok('path names', x.j.categories.primary.path.length===4);
ok('one event', x.j.events.length===evN+1 && x.j.events.at(-1).action==='categorized', JSON.stringify(x.j.events.at(-1)));
ok('event no snapshot leaked', !('snapshot' in x.j.events.at(-1)) || x.j.events.at(-1).snapshot==null);
ok('answers untouched', JSON.stringify(x.j.answers)===JSON.stringify(before.answers));
let y=await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:x.j.revision,primary:'1.1.1.5',secondary:['2.1','2.3.3']});
ok('no-op no event no bump', y.s===200 && y.j.revision===x.j.revision && y.j.events.length===x.j.events.length);
// list filters
const f=async q=>(await api('GET','/api/admin/surveys?category='+encodeURIComponent(q))).j;
ok('filter leaf primary', (await f('1.1.1.5')).some(z=>z.id===r.id));
ok('filter leaf secondary', (await f('2.3.3')).some(z=>z.id===r.id));
ok('filter branch 2', (await f('2')).some(z=>z.id===r.id));
ok('filter branch 1.1', (await f('1.1')).some(z=>z.id===r.id));
ok('filter 1.2 excludes', !(await f('1.2')).some(z=>z.id===r.id));
ok('filter 1.1.1.1 not 1.1.1.10 style', !(await f('1.1.1.1')).some(z=>z.id===r.id));
ok('filter invalid 400', (await api('GET','/api/admin/surveys?category=1.%25')).s===400);
ok('filter sql 400', (await api('GET',"/api/admin/surveys?category="+encodeURIComponent("1' OR '1'='1"))).s===400);
ok('list primaryCategory', (await api('GET','/api/admin/surveys')).j.find(z=>z.id===r.id).primaryCategory.code==='1.1.1.5');
// approve
x=await api('POST',`/api/admin/surveys/${r.id}/review`,{revision:y.j.revision,decision:'approve'});
ok('approve with primary', x.s===200 && x.j.status==='approved', JSON.stringify(x.j).slice(0,200));
y=await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:x.j.revision,primary:null,secondary:[]});
ok('clear primary on approved 400', y.s===400 && y.j.code==='category_required', JSON.stringify(y.j).slice(0,200));
y=await api('PUT',`/api/admin/surveys/${r.id}/categories`,{revision:x.j.revision,primary:'1.1.1.3'});
ok('change after approve', y.s===200 && y.j.status==='approved' && y.j.categories.primary.code==='1.1.1.3' && y.j.categories.secondary.length===0);
ok('content still locked', (await api('PUT',`/api/admin/surveys/${r.id}`,{revision:y.j.revision,answers:y.j.answers,restrictedAnswers:{}})).s===409);
// return/reject without category (Q1) and the AT-41-22 public-return rule
{ const r2=(await api('GET',`/api/admin/surveys/${sub[1].id}`)).j;
  x=await api('POST',`/api/admin/surveys/${r2.id}/review`,{revision:r2.revision,decision:'return',note:'Bổ sung ảnh'});
  if (EXPECT_RETURN==='allowed') ok('return without category ok', x.s===200 && x.j.status==='returned', x.s);
  else { ok('public return blocked 409', x.s===409 && x.j.code==='return_disabled_public', x.s+JSON.stringify(x.j).slice(0,120));
         const z=(await api('GET',`/api/admin/surveys/${r2.id}`)).j; ok('blocked return: status/revision/events unchanged', z.status==='submitted' && z.revision===r2.revision && z.events.length===r2.events.length); }
  const r3=(await api('GET',`/api/admin/surveys/${sub[2].id}`)).j;
  x=await api('POST',`/api/admin/surveys/${r3.id}/review`,{revision:r3.revision,decision:'reject',note:'Trùng hồ sơ'});
  ok('reject without category ok', x.s===200 && x.j.status==='rejected', x.s);
  y=await api('PUT',`/api/admin/surveys/${r3.id}/categories`,{revision:x.j.revision,primary:'2.2'});
  ok('categorize rejected ok', y.s===200 && y.j.categories.primary.code==='2.2');
  y=await api('PUT',`/api/admin/surveys/${r3.id}/categories`,{revision:y.j.revision,primary:null});
  ok('clear on rejected ok', y.s===200 && y.j.categories.primary===null);
}
// Q3-B gate: phi_vat_the without cap_1 cannot be approved even with a primary category
{ let p=(await api('GET',`/api/admin/surveys/${pvt.id}`)).j;
  const c=await api('PUT',`/api/admin/surveys/${pvt.id}/categories`,{revision:p.revision,primary:'1.2.1.1'});
  x=await api('POST',`/api/admin/surveys/${pvt.id}/review`,{revision:c.j.revision,decision:'approve'});
  ok('approve blocked by required_on_approve', x.s===422 && (x.j.errors||[]).some(e=>e.code==='required_on_approve'), x.s);
}
console.log(`PROBE ${pass}/${pass+fail}`); if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify({id:r.id, rid2: sub[1].id}));
process.exitCode = fail ? 1 : 0;
