import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';

// Shared live-test fixtures for academic journeys. Everything is created through real APIs on a disposable backend.
export const live=Boolean(process.env.ICI_LIVE_API&&process.env.ICI_TEST_USERNAME&&process.env.ICI_TEST_PASSWORD);
export const password=`Journey-Check-${Date.now()}-Aa1!`;

export async function openContext(browser,username,pass){
  const context=await browser.newContext({baseURL:test.info().project.use.baseURL});
  await context.route('https://fonts.googleapis.com/**',r=>r.abort());await context.route('https://fonts.gstatic.com/**',r=>r.abort());
  const page=await context.newPage();page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/sign-in');
  await page.getByLabel('Username',{exact:true}).fill(username);await page.getByLabel('Password',{exact:true}).fill(pass);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
  const headers={Authorization:`Bearer ${await page.evaluate(()=>sessionStorage.getItem('ici_access_token'))}`};
  return {context,page,headers,errors};
}
export const must=async(response,status)=>{const body=await response.text();expect(response.status(),body).toBe(status);return body?JSON.parse(body):null;};

/** One term/section/subject/teacher/adviser/registrar with `students` confirmed, sectioned and on the class roster. */
export async function seedClass(browser,{students=1}={}){
  const admin=await openContext(browser,process.env.ICI_TEST_USERNAME,process.env.ICI_TEST_PASSWORD);
  const api=admin.page.request,h=admin.headers,tag=randomUUID().replace(/[^a-z]/g,'').slice(0,6)||'qa';
  const ref=await must(await api.get('/api/intake/reference-data',{headers:h}),200);
  const campus=ref.campuses[0],program=ref.programs.find(p=>p.code==='STEM');
  const year=await must(await api.post('/api/setup/academic-years',{headers:h,data:{label:`J-${Date.now()}`.slice(0,20),startsOn:'2026-06-01',endsOn:'2027-05-31'}}),201);
  const term=await must(await api.post('/api/setup/terms',{headers:h,data:{academicYearId:year.id,code:'J1',name:'Journey term',startsOn:'2026-06-01',endsOn:'2026-12-31'}}),201);
  const period=await must(await api.post('/api/setup/grading-periods',{headers:h,data:{termId:term.id,code:'Q1',sequence:1,startsOn:'2026-06-01',endsOn:'2026-08-31'}}),201);
  const subject=await must(await api.post('/api/setup/subjects',{headers:h,data:{code:`J${Date.now()}`.slice(0,12),name:'Journey Mathematics',units:1,active:true}}),201);
  const section=await must(await api.post('/api/sections',{headers:h,data:{campusId:campus.id,termId:term.id,programId:program.id,name:`Journey-${tag}`,gradeLevel:'11',capacity:10,room:'J-101'}}),201);
  const mk=async(role,label)=>{const username=`j_${label}_${Date.now()}`;const body=await must(await api.post('/api/admin/accounts',{headers:h,data:{username,email:`${username}@example.invalid`,fullName:`Journey ${label}`,password,role,campusIds:[campus.id]}}),201);return {username,id:body.id};};
  const teacher=await mk('ROLE_TEACHER','teacher'),otherTeacher=await mk('ROLE_TEACHER','other'),adviser=await mk('ROLE_ADVISER','adviser'),registrar=await mk('ROLE_REGISTRAR','registrar');
  const people=[];
  for(let i=0;i<students;i++){
    // Fully random identity: duplicate detection (correctly) flags look-alike names that share a birth date.
    const letters=n=>randomUUID().replace(/[^a-z]/g,'').padEnd(n,'q').slice(0,n),cap=w=>w[0].toUpperCase()+w.slice(1);
    const first=cap(letters(9)),last=cap(letters(9)),dob=`2009-${String(1+Math.floor(Math.random()*12)).padStart(2,'0')}-${String(1+Math.floor(Math.random()*28)).padStart(2,'0')}`;
    let app=await must(await api.post('/api/intake/applications',{headers:h,data:{campusId:campus.id,termId:term.id,programId:program.id,category:'new',firstName:first,lastName:last,birthDate:dob,voucher:'QVR',track:'ACADEMIC',gradeLevel:'11',guardians:[],lrn:`7${String(Date.now()+i).slice(-11)}`}}),201);
    app=await must(await api.post(`/api/intake/applications/${app.id}/review`,{headers:h,data:{version:app.version}}),200);
    for(const code of ['PSA','FORM137','COMPLETION','GOOD_MORAL'])await must(await api.put(`/api/applications/${app.id}/requirements/${code}`,{headers:h,data:{status:'submitted',version:0,notes:'journey credential inspected'}}),200);
    await must(await api.put(`/api/applications/${app.id}/attendance/2026-06-01`,{headers:h,data:{status:'present',version:0}}),200);
    const enrolled=await must(await api.post(`/api/applications/${app.id}/confirm-enrollment`,{headers:h,data:{version:app.version}}),200);
    await must(await api.put(`/api/enrollments/${enrolled.enrollment.id}/section`,{headers:h,data:{sectionId:section.id,version:enrolled.enrollment.version}}),200);
    people.push({first,last,enrollmentId:enrolled.enrollment.id});
  }
  const reg=await openContext(browser,registrar.username,password);
  const offering=await must(await reg.page.request.post('/api/academic/class-offerings',{headers:reg.headers,data:{academicYearId:year.id,termId:term.id,sectionId:section.id,subjectId:subject.id,teacherId:teacher.id}}),201);
  const sectionNow=await must(await reg.page.request.get(`/api/sections/${section.id}`,{headers:reg.headers}),200);
  await must(await reg.page.request.put(`/api/academic/sections/${section.id}/adviser`,{headers:reg.headers,data:{academicYearId:year.id,termId:term.id,adviserId:adviser.id,version:sectionNow.version}}),200);
  const classId=offering.id??offering.classId;expect(classId).toBeTruthy();
  return {admin,reg,campus,year,term,period,subject,section,teacher,otherTeacher,adviser,registrar,people,classId};
}

// Grade Entry reads ?classId=&academicYearId=&termId= once on arrival, so a test opens the class it seeded directly.
export const gradeEntryUrl=f=>`/academic/grade-entry?classId=${f.classId}&academicYearId=${f.year.id}&termId=${f.term.id}`;

// Grade Entry lists every term as "<year> · <term>"; choose the one belonging to the named academic year.
export async function pickTermOfYear(page,yearLabel){
  const select=page.getByRole('combobox',{name:/^Term/});
  const value=await select.locator('option').filter({hasText:yearLabel}).first().getAttribute('value');
  await select.selectOption(value);
}
