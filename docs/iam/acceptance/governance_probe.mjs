import fs from 'node:fs'; import { readOwner, loginFull, enrolMfa, client } from './lib.mjs';
const B=process.env.BASE??'http://127.0.0.1:8797';
const OW=readOwner(process.env.OWNER_FILE); const oe=OW.email, op=OW.password; const key=fs.readFileSync(process.env.KEY_FILE,'utf8').trim();
let pass=0,fail=0; const ok=(n,c,x)=>{c?pass++:fail++; if(!c) console.log('FAIL '+n+' '+JSON.stringify(x).slice(0,260));};
const j=async(m,p,b,t,h={})=>{const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{}),...h},body:b?JSON.stringify(b):undefined});const tx=await r.text();let d;try{d=JSON.parse(tx)}catch{d=tx}return{s:r.status,d};};
const PW='Kh0ng-De-Doan!2026';
const login=async(e,p=PW)=>(await j('POST','/api/v1/auth/login',{email:e,password:p})).d.accessToken;
const reg=async(n)=>{const e=`${n}.${Date.now()}@example.test`;await j('POST','/api/v1/auth/register',{accountType:'tourist',email:e,password:PW,fullName:'Người '+n});const t=await login(e);const me=await j('GET','/api/v1/users/me',null,t);return {e,t,id:me.d.user.id};};
const O=(await loginFull(client(B),oe,op,OW.totpSecret)).token; const oMe=(await j('GET','/api/v1/users/me',null,O)).d.user;
const sa=await reg('sysadmin'), mod=await reg('mod'), m1=await reg('merchant1'), m2=await reg('outsider'), c1=await reg('collab');
// grants
let g=await j('POST',`/api/v1/users/${sa.id}/admin-grants`,{profileCode:'SYSTEM_ADMIN',scopeType:'global',reason:'thử'},O); ok('owner grants SYSTEM_ADMIN',g.s<300,g);
g=await j('POST',`/api/v1/users/${mod.id}/admin-grants`,{profileCode:'CONTENT_MODERATOR',scopeType:'global',reason:'thử'},O); ok('owner grants MODERATOR',g.s<300,g);
let nm=await j('GET','/api/v1/users',null,sa.t); ok('new admin without MFA ⇒ 403 mfa_enrollment_required',nm.s===403&&(nm.d.error?.code??nm.d.code)==='mfa_enrollment_required',nm);
for (const a of [sa,mod]) { const en=await enrolMfa(client(B),a.t,PW); ok('enrol TOTP '+a.e.split('.')[0],en.confirm.s===200&&en.recoveryCodes?.length===10,en.confirm); a.secret=en.secret; }
ok('sysadmin effective right after MFA enrolment (list users)',(await j('GET','/api/v1/users',null,sa.t)).s===200);
ok('sysadmin cannot grant',(await j('POST',`/api/v1/users/${m2.id}/admin-grants`,{profileCode:'DATA_EDITOR',scopeType:'global',reason:'x'},sa.t)).s===403);
ok('sysadmin cannot grant self OWNER',(await j('POST',`/api/v1/users/${sa.id}/admin-grants`,{profileCode:'OWNER',scopeType:'global',reason:'x'},sa.t)).s===403);
let r=await j('POST',`/api/v1/users/${oMe.id}/status`,{action:'lock',reason:'x'},sa.t); ok('sysadmin cannot lock owner',r.s===403,r);
r=await j('POST',`/api/v1/users/${mod.id}/status`,{action:'lock',reason:'x'},sa.t); ok('sysadmin cannot lock another admin',r.s===403,r);
ok('sysadmin cannot create profile',(await j('POST','/api/v1/admin-profiles',{code:'X1',name:'X',permissions:['resource.V']},sa.t)).s===403);
// owner protections
const og=(await j('GET',`/api/v1/users/${oMe.id}`,null,O)).d; const ownerGrant=JSON.stringify(og).match(/"id":"([0-9a-f-]{36})"[^}]*"profileCode":"OWNER"|"profileCode":"OWNER"[^}]*"id":"([0-9a-f-]{36})"/);
const gid=ownerGrant?(ownerGrant[1]||ownerGrant[2]):null; ok('found owner grant id',!!gid,og);
r=await j('POST',`/api/v1/users/${oMe.id}/admin-grants/${gid}/revoke`,{reason:'x'},O); ok('cannot revoke last owner',r.s===409,r);
r=await j('POST',`/api/v1/users/${oMe.id}/status`,{action:'lock',reason:'x'},O); ok('owner cannot lock self/last owner',r.s>=400&&r.s<500,r);
r=await j('POST',`/api/v1/users/${oMe.id}/admin-grants`,{profileCode:'DATA_EDITOR',scopeType:'global',reason:'x'},O); ok('cannot grant to self',r.s>=400&&r.s<500,r);
r=await j('POST','/api/v1/admin-profiles',{code:'DANGER_X',name:'Nguy hiểm',permissions:['resource.V','iam_grant.C']},O); ok('dangerous permission rejected',r.s===400,r);
r=await j('PATCH','/api/v1/admin-profiles/OWNER',{name:'x'},O); ok('system profile immutable',r.s===409,r);
r=await j('POST','/api/v1/admin-profiles/CONTENT_MODERATOR/archive',{},O); ok('archive system/in-use refused',r.s===409,r);
// privacy & moderator
ok('moderator cannot list users',(await j('GET','/api/v1/users',null,mod.t)).s===403);
ok('tourist cannot list users',(await j('GET','/api/v1/users',null,m2.t)).s===403);
ok('tourist cannot read other user',(await j('GET',`/api/v1/users/${sa.id}`,null,m2.t)).s===403);
// legacy key on IAM
for (const p of ['/api/v1/users','/api/v1/roles','/api/v1/admin-profiles','/api/v1/tenants','/api/v1/audit-events',`/api/v1/users/${m2.id}`]) ok('legacy key 401 '+p,(await j('GET',p,null,null,{'x-admin-key':key})).s===401);
ok('legacy key cannot grant',(await j('POST',`/api/v1/users/${m2.id}/admin-grants`,{profileCode:'OWNER',scopeType:'global',reason:'x'},null,{'x-admin-key':key})).s===401);
// tenants
r=await j('POST','/api/v1/tenants',{kind:'merchant',name:'Hộ Gốm Thử'},m1.t); ok('apply merchant',r.s<300,r); const tid=r.d.tenant?.id??r.d.id;
ok('pending: not merchant yet',!((await j('GET','/api/v1/users/me',null,m1.t)).d.user.roles.includes('ROLE_MERCHANT')));
ok('applicant cannot self-approve',(await j('POST',`/api/v1/tenants/${tid}/decision`,{decision:'approve',note:'x'},m1.t)).s===403);
ok('outsider tenant 404',(await j('GET',`/api/v1/tenants/${tid}`,null,m2.t)).s===404);
ok('outsider members 404',(await j('GET',`/api/v1/tenants/${tid}/members`,null,m2.t)).s===404);
ok('outsider patch 404',(await j('PATCH',`/api/v1/tenants/${tid}`,{name:'Chiếm'},m2.t)).s===404);
ok('spoofed x-tenant-id no effect',(await j('GET',`/api/v1/tenants/${tid}`,null,m2.t,{'x-tenant-id':tid})).s===404);
r=await j('POST',`/api/v1/tenants/${tid}/decision`,{decision:'approve',note:'Đủ điều kiện'},sa.t); ok('sysadmin approves tenant',r.s<300,r);
ok('merchant role derived',(await j('GET','/api/v1/users/me',null,m1.t)).d.user.roles.includes('ROLE_MERCHANT'));
r=await j('POST',`/api/v1/tenants/${tid}/members`,{email:c1.e,memberRole:'collaborator'},m1.t); ok('owner adds collaborator',r.s<300,r);
ok('collaborator cannot add members',(await j('POST',`/api/v1/tenants/${tid}/members`,{email:m2.e,memberRole:'manager'},c1.t)).s===403);
ok('collaborator cannot patch tenant',(await j('PATCH',`/api/v1/tenants/${tid}`,{name:'Đổi'},c1.t)).s===403);
r=await j('POST',`/api/v1/tenants/${tid}/members`,{email:c1.e,memberRole:'owner'},m1.t); ok('cannot add as owner',r.s===400||r.s===403||r.s===409,r);
r=await j('POST',`/api/v1/tenants/${tid}/members/${m1.id}/revoke`,{},m1.t); ok('cannot revoke last tenant owner',r.s===409,r);
// immediate revoke
const sag=JSON.stringify((await j('GET',`/api/v1/users/${sa.id}`,null,O)).d).match(/"id":"([0-9a-f-]{36})"[^}]*"profileCode":"SYSTEM_ADMIN"|"profileCode":"SYSTEM_ADMIN"[^}]*"id":"([0-9a-f-]{36})"/);
r=await j('POST',`/api/v1/users/${sa.id}/admin-grants/${sag[1]||sag[2]}/revoke`,{reason:'hết nhiệm vụ'},O); ok('owner revokes sysadmin',r.s<300,r);
ok('revoked sysadmin loses access immediately',(await j('GET','/api/v1/users',null,sa.t)).s===403);
// lock kicks session
const u=(await j('GET',`/api/v1/users/${m2.id}`,null,O)).d; const rev=u.user?.revision??u.revision;
r=await j('POST',`/api/v1/users/${m2.id}/status`,{action:'lock',reason:'vi phạm',revision:rev},O); ok('owner locks user',r.s<300,r);
ok('locked user token dead',(await j('GET','/api/v1/users/me',null,m2.t)).s===401);
// audit
const a=await j('GET','/api/v1/audit-events?pageSize=100',null,O); const acts=JSON.stringify(a.d);
for (const k of ['iam.grant.create','iam.grant.revoke','iam.user.lock','tenant.apply','tenant.approve','tenant.member.add']) ok('audit has '+k,acts.includes(k));
ok('audit no password/hash',!/argon2|"password"/.test(acts));
ok('moderator cannot read audit',(await j('GET','/api/v1/audit-events',null,mod.t)).s===403);
console.log(`p3: ${pass}/${pass+fail}`);
