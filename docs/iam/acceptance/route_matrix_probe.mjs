import fs from 'node:fs'; import crypto from 'node:crypto';
const routesFile=process.env.ROUTES_FILE;
const routes = fs.readFileSync(routesFile,'utf8').trim().split('\n').map(l=>l.split(' '));
const A=process.env.BASE??'http://127.0.0.1:8797', B=process.env.BASE_DISABLED??'http://127.0.0.1:8798';
const keyA=fs.readFileSync(process.env.KEY_FILE,'utf8').trim(), keyB=fs.readFileSync(process.env.KEY_FILE_DISABLED,'utf8').trim();
let pass=0, fail=0; const bad=[];
const call=async(base,m,p,h={})=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...h},body:['GET','DELETE'].includes(m)?undefined:'{}'});await r.arrayBuffer();return r.status;};
const fill=p=>p.replace(/:id|:villageId|:mediaId|:surveyId/g,crypto.randomUUID()).replace(':key','sites').replace(':code','1.1').replace(':group','kien_truc');
async function tourist(base){const e=`t${Date.now()}${Math.random()}@example.test`;await fetch(base+'/api/v1/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accountType:'tourist',email:e,password:'Kh0ng-De-Doan!2026',fullName:'Khách Thử'})});const r=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:e,password:'Kh0ng-De-Doan!2026'})});return (await r.json()).accessToken;}
const tA=await tourist(A);
const chk=(n,c)=>{c?pass++:(fail++,bad.push(n));};
for (const [m,p] of routes){ const u=fill(p);
  chk(`anon ${m} ${p}`, (await call(A,m,u))===401);
  chk(`tourist ${m} ${p}`, (await call(A,m,u,{authorization:'Bearer '+tA}))===403);
  chk(`tourist+validkey ${m} ${p}`, (await call(A,m,u,{authorization:'Bearer '+tA,'x-admin-key':keyA}))===403);
  chk(`spoofed roles ${m} ${p}`, (await call(A,m,u,{'x-user-roles':'ROLE_ADMIN','x-user-id':crypto.randomUUID()}))===401);
  chk(`disabled+validkey ${m} ${p}`, (await call(B,m,u,{'x-admin-key':keyB}))===401);
  const s=await call(A,m,u,{'x-admin-key':keyA}); chk(`enabled key not 401/403 ${m} ${p}`, s!==401&&s!==403);
}
for (const p of ['/api/v1/users','/api/v1/users/me']) chk(`legacy key cannot reach ${p}`, (await call(A,'GET',p,{'x-admin-key':keyA}))===401);
console.log(bad.slice(0,30).join('\n')); console.log(`p2: ${pass}/${pass+fail} over ${routes.length} routes`);
