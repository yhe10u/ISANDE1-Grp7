import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';

// Live authorization matrix: campus scoping and role boundaries enforced by the running API (not just the UI).
const live=process.env.ICI_LIVE_API&&process.env.ICI_TEST_USERNAME&&process.env.ICI_TEST_PASSWORD;
const password=`Scope-Check-${Date.now()}-Aa1!`;

async function session(browser,username,pass){
  const context=await browser.newContext({baseURL:test.info().project.use.baseURL});
  const page=await context.newPage();
  const response=await page.request.post('/api/auth/login',{data:{username,password:pass}});expect(response.status()).toBe(200);
  const token=(await response.json()).accessToken;
  return {context,request:page.request,headers:{Authorization:`Bearer ${token}`}};
}

test('campus-scoped staff cannot read or change another campus; roles stay inside their permissions',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(180000);
  const admin=await session(browser,process.env.ICI_TEST_USERNAME,process.env.ICI_TEST_PASSWORD);
  const ref=await (await admin.request.get('/api/intake/reference-data',{headers:admin.headers})).json();
  expect(ref.campuses.length).toBeGreaterThanOrEqual(2);
  const [home,away]=ref.campuses,program=ref.programs.find(p=>p.code==='STEM');
  const year=await (await admin.request.post('/api/setup/academic-years',{headers:admin.headers,data:{label:`S-${Date.now()}`.slice(0,20),startsOn:'2026-06-01',endsOn:'2027-05-31'}})).json();
  const term=await (await admin.request.post('/api/setup/terms',{headers:admin.headers,data:{academicYearId:year.id,code:'S1',name:'Scope term',startsOn:'2026-06-01',endsOn:'2026-12-31'}})).json();
  const mk=async(role,label,campusIds)=>{const username=`s_${label}_${Date.now()}`;const r=await admin.request.post('/api/admin/accounts',{headers:admin.headers,data:{username,email:`${username}@example.invalid`,fullName:`Scope ${label}`,password,role,campusIds}});expect(r.status(),await r.text()).toBe(201);return username;};
  const homeRegistrar=await mk('ROLE_REGISTRAR','home_reg',[home.id]),awayRegistrar=await mk('ROLE_REGISTRAR','away_reg',[away.id]);
  const teacher=await mk('ROLE_TEACHER','teacher',[home.id]),cashier=await mk('ROLE_CASHIER_REF','cashier',[home.id]),guidance=await mk('ROLE_GUIDANCE','guidance',[home.id]);

  // An applicant that exists only at the "away" campus.
  const applicant=await admin.request.post('/api/intake/applications',{headers:admin.headers,data:{campusId:away.id,termId:term.id,programId:program.id,category:'new',firstName:`Scope${randomUUID().replace(/[^a-z]/g,'').slice(0,6)}`,lastName:'Elsewhere',birthDate:'2009-08-17',voucher:'QVR',track:'ACADEMIC',gradeLevel:'11',guardians:[]}});
  expect(applicant.status(),await applicant.text()).toBe(201);const away_app=await applicant.json();

  const reg=await session(browser,homeRegistrar,password);
  // Reads of another campus's record are hidden, and writes are rejected.
  expect([403,404]).toContain((await reg.request.get(`/api/intake/applications/${away_app.id}`,{headers:reg.headers})).status());
  expect([403,404]).toContain((await reg.request.post(`/api/intake/applications/${away_app.id}/review`,{headers:reg.headers,data:{version:away_app.version}})).status());
  expect([403,404]).toContain((await reg.request.put(`/api/applications/${away_app.id}/requirements/PSA`,{headers:reg.headers,data:{status:'submitted',version:0,notes:'cross-campus attempt'}})).status());
  const queueResponse=await reg.request.get(`/api/enrollment/applications?termId=${term.id}&size=100`,{headers:reg.headers});expect(queueResponse.status()).toBe(200);
  const queue=await queueResponse.json();expect(Array.isArray(queue.items),'queue must expose items so this check is not vacuous').toBe(true);
  expect(queue.items.some(item=>item.id===away_app.id)).toBe(false);
  const awayQueue=await (await (await session(browser,awayRegistrar,password)).request.get(`/api/enrollment/applications?termId=${term.id}&size=100`,{headers:(await session(browser,awayRegistrar,password)).headers})).json();
  expect(awayQueue.items.some(item=>item.id===away_app.id),'the in-scope registrar does see it').toBe(true);
  // Cannot create an applicant at a campus outside its grant.
  const create=await reg.request.post('/api/intake/applications',{headers:reg.headers,data:{campusId:away.id,termId:term.id,programId:program.id,category:'new',firstName:'Denied',lastName:'Applicant',birthDate:'2009-08-17',voucher:'QVR',track:'ACADEMIC',gradeLevel:'11',guardians:[]}});
  expect([403,404]).toContain(create.status());
  // The away registrar does see it.
  const awayReg=await session(browser,awayRegistrar,password);
  expect((await awayReg.request.get(`/api/intake/applications/${away_app.id}`,{headers:awayReg.headers})).status()).toBe(200);

  // Role boundaries: (role session) x (endpoint) -> expected class of response.
  const t=await session(browser,teacher,password),c=await session(browser,cashier,password),g=await session(browser,guidance,password);
  const forbidden=[
    [t,'GET','/api/admin/accounts','teacher cannot list staff accounts'],
    [t,'POST','/api/sections','teacher cannot create sections',{campusId:home.id,termId:term.id,programId:program.id,name:'Denied',gradeLevel:'11',capacity:1,room:'1'}],
    [t,'GET','/api/academic/grading-windows','teacher cannot read registrar grading controls'],
    [t,'GET','/api/enrollment/applications','teacher cannot read the applicant queue'],
    [c,'GET','/api/admin/accounts','cashier cannot list staff accounts'],
    [c,'POST','/api/setup/subjects','cashier cannot create subjects',{code:'DENY1',name:'Denied',units:1,active:true}],
    [c,'GET','/api/academic/grading-windows','cashier cannot read grading controls'],
    [g,'GET','/api/admin/accounts','guidance cannot list staff accounts'],
    [g,'POST','/api/setup/academic-years','guidance cannot create academic years',{label:'DENY',startsOn:'2030-06-01',endsOn:'2031-05-31'}],
    [g,'GET','/api/academic/grading-windows','guidance cannot read grading controls'],
    [reg,'GET','/api/admin/accounts','registrar cannot manage staff accounts'],
  ];
  // Bodies are valid on purpose: Spring validates a body before method security runs, so an empty body would hide the authorization result.
  for(const [who,method,path,why,body] of forbidden){
    const r=await who.request.fetch(path,{method,headers:who.headers,data:body});
    expect([401,403],`${why} (got ${r.status()})`).toContain(r.status());
  }
  // No token at all.
  for(const path of ['/api/admin/accounts','/api/enrollment/applications','/api/academic/history/students','/api/sections'])
    expect((await admin.request.get(path)).status(),`${path} requires a token`).toBe(401);
  for(const s of [admin,reg,awayReg,t,c,g])await s.context.close();
});
