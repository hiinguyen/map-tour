import fs from 'node:fs'; import crypto from 'node:crypto'; import { readOwner, loginFull, client } from './lib.mjs';
const B=process.env.BASE??'http://127.0.0.1:8797'; const OW=readOwner(process.env.OWNER_FILE); const email=OW.email, pw=OW.password;
let pass=0,fail=0; const ok=(n,c,x)=>{c?pass++:fail++; console.log((c?'PASS ':'FAIL ')+n+(c?'':' '+JSON.stringify(x).slice(0,300)));};
const j=async(m,p,b,h={})=>{const r=await fetch(B+p,{method:m,headers:{'content-type':'application/json',...h},body:b?JSON.stringify(b):undefined});let t=await r.text();let d;try{d=JSON.parse(t)}catch{d=t}return{s:r.status,d,h:r.headers};};
const lf=await loginFull(client(B),email,pw,OW.totpSecret); ok('owner password step ⇒ mfaRequired, no token, no cookie',lf.login.d.mfaRequired===true&&!lf.login.d.accessToken&&!lf.login.h['set-cookie'],lf.login.d);
const l={s:lf.verify?.s,d:lf.verify?.d??{}}; ok('owner login (TOTP verified)',l.s===200&&l.d.accessToken,l);
const T=l.d.accessToken; const me=await j('GET','/api/v1/users/me',null,{authorization:'Bearer '+T});
ok('owner me has ROLE_ADMIN + OWNER',me.s===200&&me.d.user?.roles?.includes('ROLE_ADMIN')&&JSON.stringify(me.d).includes('OWNER'),me.d);
ok('no password hash in me',!JSON.stringify(me.d).includes('argon2'),'');
// alg confusion: HS256 signed with jwks public x
const jw=await j('GET','/api/v1/auth/jwks.json'); ok('jwks no private d',!JSON.stringify(jw.d).includes('"d"'),jw.d);
const [h,p]=T.split('.'); const hs=Buffer.from(JSON.stringify({alg:'HS256',typ:'at+jwt'})).toString('base64url');
const sig=crypto.createHmac('sha256',JSON.stringify(jw.d.keys[0])).update(hs+'.'+p).digest('base64url');
ok('HS256 confusion rejected',(await j('GET','/api/v1/users/me',null,{authorization:`Bearer ${hs}.${p}.${sig}`})).s===401);
const none=Buffer.from(JSON.stringify({alg:'none',typ:'at+jwt'})).toString('base64url');
ok('alg none rejected',(await j('GET','/api/v1/users/me',null,{authorization:`Bearer ${none}.${p}.`})).s===401);
const pl=JSON.parse(Buffer.from(p,'base64url'));pl.sub=crypto.randomUUID();
ok('tampered payload rejected',(await j('GET','/api/v1/users/me',null,{authorization:`Bearer ${h}.${Buffer.from(JSON.stringify(pl)).toString('base64url')}.${T.split('.')[2]}`})).s===401);
ok('spoofed x-user-id without token 401',(await j('GET','/api/v1/users/me',null,{'x-user-id':me.d.user.id,'x-user-roles':'ROLE_ADMIN'})).s===401);
// register tourist & race on failed counter
const e2=`race${Date.now()}@example.test`; const r=await j('POST','/api/v1/auth/register',{accountType:'tourist',email:e2,password:'Kh0ng-De-Doan!2026',fullName:'Nguyễn Thử'});
ok('register tourist → 202 generic, no token (IAM-OI-02)',r.s===202&&r.d.status==='accepted'&&!r.d.accessToken,r);
for (let i=0;i<6;i++) await j('POST','/api/v1/auth/login',{email:e2,password:'wrong-password-xx'});
const good=await j('POST','/api/v1/auth/login',{email:e2,password:'Kh0ng-De-Doan!2026'});
ok('after 6 wrong attempts the correct password is refused with generic 401 (temporary lockout)',good.s===401&&good.d?.error?.code==='invalid_credentials',good);
console.log(`p1: ${pass}/${pass+fail}`);
