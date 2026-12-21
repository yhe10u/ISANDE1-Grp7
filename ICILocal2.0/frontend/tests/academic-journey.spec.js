import {test,expect} from '@playwright/test';
import {live,password,openContext,must,seedClass} from './helpers/academic.js';

// Live academic journey: registrar setup -> teacher grade entry -> submission lock -> finalization -> history/advisory.
// Requires a disposable backend + administrator (same contract as the other live specs).

test('teacher encodes and submits, locks edits; registrar finalizes; history and advisory reflect it',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser),{admin,reg,year,term,period,section,teacher,otherTeacher,adviser,classId}=f,first=f.people[0].first;
  // --- teacher: encode in the real UI, save, reload, submit
  const teach=await openContext(browser,teacher.username,password);
  await teach.page.goto('/academic/grade-entry');
  await expect(teach.page.getByRole('heading',{name:'Grade Entry',exact:true})).toBeVisible();
  await teach.page.getByLabel('Academic year').selectOption(String(year.id));await teach.page.getByLabel('Term').selectOption(String(term.id));
  const cell=teach.page.getByLabel(new RegExp(`Grade for .*${first}`));
  await expect(cell).toBeVisible();
  await cell.fill('abc');await expect(teach.page.getByText('Enter 0.00–100.00 or an approved mark.')).toBeVisible();await expect(teach.page.getByRole('button',{name:'Submit grades'})).toBeDisabled();
  await cell.fill('101');await expect(teach.page.getByText('Numeric grades must be between 0.00 and 100.00.')).toBeVisible();
  await cell.fill('91.5');await teach.page.getByRole('button',{name:'Save draft'}).click();
  await expect(teach.page.getByText('Draft grades saved.')).toBeVisible();
  await teach.page.reload();await teach.page.getByLabel('Academic year').selectOption(String(year.id));await teach.page.getByLabel('Term').selectOption(String(term.id));
  await expect(teach.page.getByLabel(new RegExp(`Grade for .*${first}`))).toHaveValue('91.50');
  await teach.page.getByRole('button',{name:'Submit grades'}).click();await expect(teach.page.getByRole('heading',{name:'Submit grades?'})).toBeVisible();
  await teach.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(teach.page.getByText('Grades submitted. This grading period is now read-only.')).toBeVisible();
  await expect(teach.page.getByLabel(new RegExp(`Grade for .*${first}`))).toBeDisabled();
  await expect(teach.page.getByRole('button',{name:'Submit grades'})).toBeDisabled();

  // --- authorization and immutability at the API
  const gradesUrl=`/api/academic/classes/${classId}/grades?academicYearId=${year.id}&termId=${term.id}&gradingPeriodId=${period.id}`;
  const book=await must(await teach.page.request.get(gradesUrl,{headers:teach.headers}),200);expect(book.state).toBe('submitted');
  const row=book.students.find(s=>s.name.includes(first));expect(Number(row.value)).toBe(91.5);
  const edit=await teach.page.request.put(`/api/academic/classes/${classId}/grades`,{headers:teach.headers,data:{academicYearId:year.id,termId:term.id,gradingPeriodId:period.id,entries:[{enrollmentId:row.enrollmentId,value:50,mark:null,version:row.version}]}});expect(edit.status()).toBe(409);
  const other=await openContext(browser,otherTeacher.username,password);
  expect([403,404]).toContain((await other.page.request.get(gradesUrl,{headers:other.headers})).status());
  expect((await other.page.request.get('/api/academic/grading-windows',{headers:other.headers})).status()).toBe(403);
  await other.context.close();

  // --- registrar finalizes the section/period with a versioned, reasoned, audited action
  const windowUrl=`/api/academic/sections/${section.id}/grading-periods/${period.id}`;
  const win=await must(await reg.page.request.get(`${windowUrl}/window`,{headers:reg.headers}),200);
  const missingReason=await reg.page.request.post(`${windowUrl}/finalize`,{headers:reg.headers,data:{version:win.window.version,reason:'   '}});expect(missingReason.status()).toBe(400);
  await must(await reg.page.request.post(`${windowUrl}/finalize`,{headers:reg.headers,data:{version:win.window.version,reason:'Journey QA review completed'}}),200);
  const again=await reg.page.request.post(`${windowUrl}/finalize`,{headers:reg.headers,data:{version:win.window.version,reason:'repeat'}});expect(again.status()).toBe(409);

  // --- registrar history screen shows the finalized grade
  await reg.page.goto('/academic/registrar-records');
  await reg.page.getByLabel('Name, LRN or student number').fill(first);
  // Search is debounced: target the row for this student rather than whichever row is first at click time.
  await reg.page.getByRole('row',{name:new RegExp(first)}).getByRole('button',{name:/Open history for/}).click();
  await expect(reg.page.getByRole('heading',{name:new RegExp(`${first} ${f.people[0].last}`),level:2})).toBeVisible();
  await expect(reg.page.getByRole('cell',{name:'Journey Mathematics',exact:true})).toBeVisible();
  await expect(reg.page.getByRole('cell',{name:/91\.5/})).toBeVisible();
  await expect(reg.page.getByText('Credential completion')).toBeVisible();

  // --- adviser sees the roster; only advisory screens, not grade entry
  const adv=await openContext(browser,adviser.username,password);
  await adv.page.goto('/academic/advisory');
  await expect(adv.page.getByRole('heading',{name:'Advisory Class',exact:true})).toBeVisible();
  await expect(adv.page.getByText(first).first()).toBeVisible();
  await adv.page.goto('/academic/grade-entry');await expect(adv.page.getByRole('heading',{name:'Access denied',exact:true})).toBeVisible();

  for(const c of [admin,reg,teach,adv])expect(c.errors).toEqual([]);
  for(const c of [admin,reg,teach,adv])await c.context.close();
});
