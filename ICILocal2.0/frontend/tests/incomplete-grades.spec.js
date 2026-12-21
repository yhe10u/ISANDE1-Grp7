import {test,expect} from '@playwright/test';
import {live,password,openContext,seedClass} from './helpers/academic.js';

// Live journey for the Incomplete (INC) grade lifecycle:
// teacher records INC -> registrar logs a follow-up -> teacher proposes a grade -> registrar closes the case -> history shows the final mark.
test('INC mark opens a case that is followed up, proposed by the teacher and closed by the registrar',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser,{students:2}),{reg,year,term,teacher}=f,[inc,normal]=f.people;

  // Teacher records INC for one student and a numeric grade for the other, then submits.
  const teach=await openContext(browser,teacher.username,password);
  await teach.page.goto('/academic/grade-entry');
  await teach.page.getByLabel('Academic year').selectOption(String(year.id));await teach.page.getByLabel('Term').selectOption(String(term.id));
  const cell=name=>teach.page.getByLabel(new RegExp(`Grade for .*${name}`));
  await expect(cell(inc.first)).toBeVisible();
  await cell(inc.first).fill('inc');await expect(cell(inc.first)).toHaveValue('INC');await expect(teach.page.getByText('Non-numeric mark')).toBeVisible();
  await cell(normal.first).fill('88');
  await teach.page.getByRole('button',{name:'Submit grades'}).click();await teach.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(teach.page.getByText('Grades submitted. This grading period is now read-only.')).toBeVisible();

  // Registrar sees exactly one live case for the INC student, with the live-records banner (not mock).
  const open=async(ctx)=>{await ctx.page.goto('/academic/incomplete-grades');await expect(ctx.page.getByText('LIVE RECORDS')).toBeVisible();await ctx.page.getByPlaceholder('Student, case, subject or teacher').fill(inc.first);};
  await open(reg);
  await expect(reg.page.getByText(/Showing 1 /)).toBeVisible();
  await expect(reg.page.getByText(normal.first)).toHaveCount(0);
  await reg.page.getByRole('button',{name:/^Review /}).click();
  await expect(reg.page.getByRole('heading',{name:'Case actions'})).toBeVisible();
  await expect(reg.page.getByText('INC',{exact:true}).first()).toBeVisible();
  await reg.page.getByLabel('Communication type').selectOption('Phone');
  await reg.page.getByLabel('Follow-up note').fill('Called the guardian about the missing requirement.');
  await reg.page.getByRole('button',{name:'Save follow-up'}).click();
  await expect(reg.page.getByText('Follow-up saved. No message was sent to the teacher.')).toBeVisible();
  await expect(reg.page.getByText('Called the guardian about the missing requirement.')).toBeVisible();

  // Teacher proposes the completed grade for registrar review.
  await open(teach);
  await teach.page.getByRole('button',{name:/^Review /}).click();
  await expect(teach.page.getByText('Called the guardian about the missing requirement.')).toBeVisible();
  await teach.page.getByLabel('Proposed grade').fill('101');
  await teach.page.getByLabel('Completion note').fill('Make-up exam completed.');
  await teach.page.getByRole('button',{name:'Submit proposal'}).click();
  // The number input carries max=100, so the browser itself refuses to submit 101.
  expect(await teach.page.getByLabel('Proposed grade').evaluate(el=>el.validity.rangeOverflow)).toBe(true);
  await expect(teach.page.getByText('Proposed grade saved for registrar review.')).toHaveCount(0);
  await teach.page.getByLabel('Proposed grade').fill('85');
  await teach.page.getByRole('button',{name:'Submit proposal'}).click();
  await expect(teach.page.getByText('Proposed grade saved for registrar review.')).toBeVisible();

  // Registrar closes the case; the final mark is persisted and shown in the student's history.
  await open(reg);
  await reg.page.getByRole('button',{name:/^Review /}).click();
  await expect(reg.page.getByText('Proposed grade').first()).toBeVisible();
  await reg.page.getByLabel('Final grade').fill('85');
  await reg.page.getByLabel('Resolution note').fill('Make-up exam verified by the registrar.');
  await reg.page.getByRole('button',{name:'Record final mark and close'}).click();
  await expect(reg.page.getByText('Final mark and case closure saved.')).toBeVisible();
  await expect(reg.page.getByText(/This case is completed\. The final mark is 85/)).toBeVisible();
  await reg.page.reload();await reg.page.getByPlaceholder('Student, case, subject or teacher').fill(inc.first);
  await expect(reg.page.getByText(/Showing 0 /)).toBeVisible();   // completed cases leave the default incomplete list

  await reg.page.goto('/academic/registrar-records');await reg.page.getByLabel('Name, LRN or student number').fill(inc.first);
  await reg.page.getByRole('row',{name:new RegExp(inc.first)}).getByRole('button',{name:/Open history for/}).click();
  await expect(reg.page.getByRole('cell',{name:/^85/})).toBeVisible();

  for(const c of [reg,teach,f.admin])expect(c.errors).toEqual([]);
  for(const c of [reg,teach,f.admin])await c.context.close();
});
