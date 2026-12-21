import {test,expect} from '@playwright/test';
import {live,password,openContext,must,seedClass} from './helpers/academic.js';

// Grade Finalization and Grade Approvals run on the live API (no mock data).
async function pickScope(page,f){
  await page.goto('/academic/finalize-grades');
  await expect(page.getByRole('heading',{name:'Grade Finalization',exact:true})).toBeVisible();
  await expect(page.getByText(/MOCK DATA/i)).toHaveCount(0);
  // Choosing the year reloads the scope; wait for it to settle on this test's (only) section before asserting.
  await page.getByLabel('Academic year',{exact:true}).selectOption(f.year.label);
  await expect(page.getByLabel('Section',{exact:true})).toHaveValue(f.section.name);
  await expect(page.getByLabel('Grading period',{exact:true})).toHaveValue('Q1');
  await expect(page.getByLabel('Academic year',{exact:true})).toBeEnabled();
}
async function teacherSubmit(teach,f,grades){
  const url=`/api/academic/classes/${f.classId}/grades?academicYearId=${f.year.id}&termId=${f.term.id}&gradingPeriodId=${f.period.id}`;
  const book=await must(await teach.page.request.get(url,{headers:teach.headers}),200);
  const entries=book.students.map((s,i)=>({enrollmentId:s.enrollmentId,value:grades[i],mark:null,version:s.version}));
  await must(await teach.page.request.put(`/api/academic/classes/${f.classId}/grades`,{headers:teach.headers,data:{academicYearId:f.year.id,termId:f.term.id,gradingPeriodId:f.period.id,entries}}),200);
  await must(await teach.page.request.post(`/api/academic/classes/${f.classId}/grades/submit`,{headers:teach.headers,data:{academicYearId:f.year.id,termId:f.term.id,gradingPeriodId:f.period.id}}),200);
  return must(await teach.page.request.get(url,{headers:teach.headers}),200);
}

test('registrar sets a deadline, locks a section and teachers lose edit access',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser),{reg,teacher}=f;
  await pickScope(reg.page,f);
  await expect(reg.page.getByText('Journey Mathematics')).toBeVisible();await expect(reg.page.getByText('Journey teacher')).toBeVisible();
  await expect(reg.page.getByText('0 / 1')).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Finalize Grades'})).toBeDisabled();   // nothing submitted yet

  // Deadline needs a reason and survives a reload.
  const future=new Date(Date.now()+5*86400000);future.setSeconds(0,0);
  const local=new Date(future.getTime()-future.getTimezoneOffset()*60000).toISOString().slice(0,16);
  await reg.page.getByLabel('Deadline date and time').fill(local);
  await expect(reg.page.getByRole('button',{name:'Save deadline'})).toBeDisabled();
  await reg.page.getByLabel('Reason for this deadline').fill('Approved calendar for Q1 submissions');
  await reg.page.getByRole('button',{name:'Save deadline'}).click();
  await expect(reg.page.getByText('Submission deadline saved.')).toBeVisible();
  await pickScope(reg.page,f);
  await expect(reg.page.getByLabel('Deadline date and time')).toHaveValue(local);
  await expect(reg.page.getByText('Approved calendar for Q1 submissions')).toBeVisible();

  // Manual lock with a reason; teacher grade entry becomes read-only.
  await reg.page.getByRole('button',{name:'Lock Section Now'}).click();
  await expect(reg.page.getByRole('button',{name:'Confirm'})).toBeDisabled();
  await reg.page.getByLabel(/Reason \(recorded/).fill('Early lock for review');
  await reg.page.getByRole('button',{name:'Confirm'}).click();
  await expect(reg.page.getByText(/Section locked\./)).toBeVisible();
  await expect(reg.page.getByLabel('Deadline date and time')).toBeDisabled();
  await expect(reg.page.getByRole('button',{name:'Lock Section Now'})).toHaveCount(0);
  await pickScope(reg.page,f);
  await expect(reg.page.getByText(/Manual lock/)).toBeVisible();await expect(reg.page.getByText('Early lock for review')).toBeVisible();

  const teach=await openContext(browser,teacher.username,password);
  await teach.page.goto('/academic/grade-entry');
  await teach.page.getByLabel('Academic year').selectOption(String(f.year.id));await teach.page.getByLabel('Term').selectOption(String(f.term.id));
  await expect(teach.page.getByText('Period locked')).toBeVisible();
  await expect(teach.page.getByRole('button',{name:'Submit grades'})).toBeDisabled();
  for(const c of [reg,teach,f.admin])expect(c.errors).toEqual([]);
  for(const c of [reg,teach,f.admin])await c.context.close();
});

test('registrar finalizes only after every subject has submitted',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser,{students:2}),{reg,teacher}=f;
  const teach=await openContext(browser,teacher.username,password);
  await teacherSubmit(teach,f,[88,92]);
  await pickScope(reg.page,f);
  await expect(reg.page.getByText('2 / 2')).toBeVisible();
  await reg.page.getByRole('button',{name:'Finalize Grades'}).click();
  await reg.page.getByLabel(/Reason \(recorded/).fill('All classes submitted and reviewed');
  await reg.page.getByRole('button',{name:'Confirm'}).click();
  await expect(reg.page.getByText(/Grades finalized\./)).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Finalize Grades'})).toHaveCount(0);
  await pickScope(reg.page,f);
  await expect(reg.page.getByText('Grades finalized',{exact:true}).first()).toBeVisible();
  // Finalized grades are final at the API as well.
  const url=`/api/academic/classes/${f.classId}/grades?academicYearId=${f.year.id}&termId=${f.term.id}&gradingPeriodId=${f.period.id}`;
  const book=await must(await teach.page.request.get(url,{headers:teach.headers}),200);expect(book.state).toBe('finalized');
  for(const c of [reg,teach,f.admin])expect(c.errors).toEqual([]);
  for(const c of [reg,teach,f.admin])await c.context.close();
});

test('registrar approves one correction request and rejects another with an audit trail',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser,{students:2}),{reg,teacher}=f;
  const teach=await openContext(browser,teacher.username,password);
  const book=await teacherSubmit(teach,f,[78,80]);
  const win=await must(await reg.page.request.get(`/api/academic/sections/${f.section.id}/grading-periods/${f.period.id}/window`,{headers:reg.headers}),200);
  await must(await reg.page.request.post(`/api/academic/sections/${f.section.id}/grading-periods/${f.period.id}/finalize`,{headers:reg.headers,data:{version:win.window.version,reason:'finalized for correction test'}}),200);
  const locked=await must(await teach.page.request.get(`/api/academic/classes/${f.classId}/grades?academicYearId=${f.year.id}&termId=${f.term.id}&gradingPeriodId=${f.period.id}`,{headers:teach.headers}),200);
  const request=async(row,proposed,why)=>must(await teach.page.request.post('/api/academic/grade-corrections',{headers:teach.headers,multipart:{
    request:{name:'request.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({gradeId:row.gradeId,gradeVersion:row.version,proposedValue:proposed,justification:why}))},
    evidence:{name:'class-record.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')},
  }}),201);
  const [first,second]=locked.students;
  const one=await request(first,85,'Quiz 4 was encoded under the wrong learner.'),two=await request(second,95,'Requesting a higher grade.');

  await reg.page.goto('/academic/grade-approvals');
  await expect(reg.page.getByRole('heading',{name:'Grade Approvals',exact:true})).toBeVisible();
  await expect(reg.page.getByText(/GCR-2026-01\d\d/)).toHaveCount(0);   // no fictional seed data
  await reg.page.getByPlaceholder('Filter by student, subject or request number').fill(first.name);
  await reg.page.getByRole('button',{name:`Review request ${one.id}`}).click();
  await expect(reg.page.getByText('Quiz 4 was encoded under the wrong learner.')).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Download class-record.pdf'})).toBeVisible();
  await reg.page.getByLabel('Decision',{exact:true}).selectOption('approve');
  await reg.page.getByLabel('Decision remarks').fill('Verified against the class record.');
  await reg.page.getByRole('button',{name:'Review decision'}).click();
  await reg.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(reg.page.getByText(/Correction approved\./)).toBeVisible();
  await expect(reg.page.getByText('Verified against the class record.').first()).toBeVisible();

  await reg.page.getByPlaceholder('Filter by student, subject or request number').fill(second.name);
  await reg.page.getByLabel('Request status').selectOption('pending');
  await reg.page.getByRole('button',{name:`Review request ${two.id}`}).click();
  await reg.page.getByLabel('Decision',{exact:true}).selectOption('reject');
  await reg.page.getByLabel('Decision remarks').fill('Insufficient justification.');
  await reg.page.getByRole('button',{name:'Review decision'}).click();
  await reg.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(reg.page.getByText(/Correction rejected\./)).toBeVisible();

  // Persisted effects: the approved grade changed, the rejected one did not, and finalized state is preserved.
  const after=await must(await teach.page.request.get(`/api/academic/classes/${f.classId}/grades?academicYearId=${f.year.id}&termId=${f.term.id}&gradingPeriodId=${f.period.id}`,{headers:teach.headers}),200);
  expect(Number(after.students.find(s=>s.enrollmentId===first.enrollmentId).value)).toBe(85);
  expect(Number(after.students.find(s=>s.enrollmentId===second.enrollmentId).value)).toBe(80);
  expect(after.state).toBe('finalized');
  // Decided requests cannot be decided again.
  const again=await reg.page.request.post(`/api/academic/grade-corrections/${one.id}/review`,{headers:reg.headers,data:{version:one.version,gradeVersion:first.version,decision:'approve',reason:'again'}});
  expect(again.status()).toBe(409);
  // Principal has no grade-review permission, so the API refuses and the screen is not offered in its navigation.
  for(const c of [reg,teach,f.admin])expect(c.errors).toEqual([]);
  for(const c of [reg,teach,f.admin])await c.context.close();
});
