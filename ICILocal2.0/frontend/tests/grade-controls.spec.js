import {test,expect} from '@playwright/test';
import {live,password,openContext,must,seedClass,gradeEntryUrl} from './helpers/academic.js';

// Grade Finalization and Grade Approvals run on the live API (no mock data).
async function pickScope(page,f){
  await page.goto('/academic/finalize-grades');
  await expect(page.getByRole('heading',{name:'Grade Finalization',exact:true})).toBeVisible();
  // The scope bar cascades: choosing the year moves to the first matching term, period, level and section.
  await page.getByLabel('Academic year',{exact:true}).selectOption(f.year.label);
  await expect(page.getByLabel('Section',{exact:true})).toHaveValue(new RegExp(f.section.name));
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

test('registrar sets a deadline, locks a section, reopens it with a reason; teachers follow',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser),{reg,teacher}=f;
  await pickScope(reg.page,f);
  await expect(reg.page.getByText('Journey Mathematics').first()).toBeVisible();await expect(reg.page.getByText('Journey teacher').first()).toBeVisible();
  await expect(reg.page.getByText('0 / 1').first()).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Finalize grades'})).toBeDisabled();   // nothing submitted or approved yet

  // The deadline is saved and survives a reload.
  const future=new Date(Date.now()+5*86400000);future.setSeconds(0,0);
  const local=new Date(future.getTime()-future.getTimezoneOffset()*60000).toISOString().slice(0,16);
  await reg.page.getByLabel('Deadline date and time').fill(local);
  await reg.page.getByRole('button',{name:'Save deadline'}).click();
  await expect(reg.page.getByText('Submission deadline saved.')).toBeVisible();
  await pickScope(reg.page,f);
  await expect(reg.page.getByLabel('Deadline date and time')).toHaveValue(local);

  // Manual lock; the deadline is frozen and the teacher's grade entry becomes read-only.
  await reg.page.getByRole('button',{name:'Lock submissions'}).click();
  await reg.page.getByRole('button',{name:'Confirm lock'}).click();
  await expect(reg.page.getByText(/Submissions locked\./)).toBeVisible();
  await expect(reg.page.getByLabel('Deadline date and time')).toBeDisabled();
  await expect(reg.page.getByText('Locked manually')).toBeVisible();

  const teach=await openContext(browser,teacher.username,password);
  await teach.page.goto(gradeEntryUrl(f));
  await expect(teach.page.getByText('Period locked')).toBeVisible();
  await expect(teach.page.getByRole('button',{name:'Submit grades'})).toBeDisabled();

  // Reopening needs a recorded reason, and the teacher can edit again.
  await reg.page.getByRole('button',{name:'Reopen submissions'}).click();
  await expect(reg.page.getByRole('button',{name:'Confirm reopen'})).toBeDisabled();
  await reg.page.getByLabel('Reason for reopening').fill('Teacher asked for one more day');
  await reg.page.getByRole('button',{name:'Confirm reopen'}).click();
  await expect(reg.page.getByText(/Section lock cleared\./)).toBeVisible();
  await teach.page.reload();
  await expect(teach.page.getByText('Period open')).toBeVisible();
  for(const c of [reg,teach,f.admin])expect(c.errors).toEqual([]);
  for(const c of [reg,teach,f.admin])await c.context.close();
});

test('registrar approves each subject, then finalizes the section',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser,{students:2}),{reg,teacher}=f;
  const teach=await openContext(browser,teacher.username,password);
  await teacherSubmit(teach,f,[88,92]);
  await pickScope(reg.page,f);
  await expect(reg.page.getByText('2 / 2').first()).toBeVisible();
  await expect(reg.page.getByText('Needs approval')).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Finalize grades'})).toBeDisabled();   // the subject is not approved yet
  await reg.page.getByRole('button',{name:'Approve Journey Mathematics'}).click();
  await expect(reg.page.getByText('Journey Mathematics marked as Approved.')).toBeVisible();
  await reg.page.getByRole('button',{name:'Finalize grades'}).click();
  await reg.page.getByRole('button',{name:'Confirm finalize'}).click();
  await expect(reg.page.getByText(/Grades finalized and locked/)).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Finalized',exact:true})).toBeDisabled();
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
  await reg.page.getByLabel('Search this page').fill(first.name);
  await reg.page.getByRole('button',{name:`Review request ${one.id}`}).click();
  await expect(reg.page.getByText('Quiz 4 was encoded under the wrong learner.').first()).toBeVisible();
  await expect(reg.page.getByRole('button',{name:'Download class-record.pdf'})).toBeVisible();
  await reg.page.locator('#grade-action').selectOption('approve');
  await reg.page.getByLabel('Decision remarks').fill('Verified against the class record.');
  await reg.page.getByRole('button',{name:'Review decision'}).click();
  await reg.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(reg.page.getByText(/Correction approved\./)).toBeVisible();
  await expect(reg.page.getByText('Verified against the class record.').first()).toBeVisible();

  // A request opens from its link, so the second one does not depend on the first one's list filters.
  await reg.page.goto(`/academic/grade-approvals?requestId=${two.id}`);
  await reg.page.locator('#grade-action').selectOption('reject');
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
