import {test,expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {live,openContext,pickTermOfYear} from './helpers/academic.js';

// Runs scripts/seed-academic-demo.py against the disposable backend, then plays the demo acts on what it created.
test('seed-academic-demo.py leaves a class ready for the grading and review demo',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(300000);
  const staffPassword=`Seed-Demo-${Date.now()}-Aa1!`;
  const output=execFileSync('python3',['-I',resolve('..','..','scripts','seed-academic-demo.py'),'--students','4','--base-url',`http://127.0.0.1:${process.env.ICI_API_PORT||'8081'}`],{
    env:{...process.env,ICI_DEMO_ADMIN_USERNAME:process.env.ICI_TEST_USERNAME,ICI_DEMO_ADMIN_PASSWORD:process.env.ICI_TEST_PASSWORD,ICI_DEMO_STAFF_PASSWORD:staffPassword},encoding:'utf8',timeout:240000});
  expect(output).not.toContain(staffPassword);   // passwords are never printed
  const pick=label=>output.match(new RegExp(`${label}\\s*:\\s*(\\S+)`))[1];
  const [registrarName,teacherName,adviserName]=[pick('Registrar'),pick('Teacher'),pick('Adviser')];
  const sectionName=output.match(/Section: (.+?) \(Grade 11 STEM\)/)[1],yearLabel=output.match(/Academic year: (Demo \d+)/)[1];
  const students=[...output.matchAll(/^\s+- (.+), (.+)$/gm)].map(m=>({last:m[1],first:m[2]}));
  expect(students).toHaveLength(4);
  const termName=output.match(/Term: (.+?) \|/)[1];
  const pipeline=[...output.matchAll(/^\s+\* (\S+), (\S+): (\S+), (\d) of 4 documents$/gm)].map(m=>({last:m[1],first:m[2],status:m[3],received:Number(m[4])}));
  expect(pipeline.map(a=>`${a.status} ${a.received}`)).toEqual(['submitted 0','submitted 2','pre_enlisted 2','pre_enlisted 4','duplicate_flag 0']);

  // Teacher: the class is there with every student; validation, INC, draft, reload, submit.
  const teach=await openContext(browser,teacherName,staffPassword);
  await teach.page.goto('/academic/grade-entry');
  await expect(teach.page.getByRole('heading',{name:'Grade Entry',exact:true})).toBeVisible();
  // Grade Entry opens on the newest year; choose the seeded one explicitly (other tests share this database).
  await pickTermOfYear(teach.page,yearLabel);
  await expect(teach.page.getByText('No assigned classes')).toHaveCount(0);
  await expect(teach.page.getByRole('combobox',{name:/^Class/})).toContainText(sectionName);
  const cell=s=>teach.page.getByLabel(new RegExp(`Grade for .*${s.first}.*${s.last}|Grade for .*${s.last}.*${s.first}`));
  for(const s of students)await expect(cell(s)).toBeVisible();
  await cell(students[0]).fill('abc');await expect(teach.page.getByText('Enter 0.00–100.00 or INC, NG, DRP')).toBeVisible();
  const marks=['91','INC','85.5','78'];
  for(const [i,s] of students.entries())await cell(s).fill(marks[i]);
  await teach.page.getByRole('button',{name:'Save draft'}).click();await expect(teach.page.getByText('Draft grades saved.')).toBeVisible();
  await teach.page.reload();await pickTermOfYear(teach.page,yearLabel);
  await expect(cell(students[1])).toHaveValue('INC');await expect(cell(students[2])).toHaveValue('85.50');
  await teach.page.getByRole('button',{name:'Submit grades'}).click();await teach.page.getByRole('button',{name:'Confirm',exact:true}).click();
  await expect(teach.page.getByText('Grades submitted. This grading period is now read-only.')).toBeVisible();

  // Adviser sees the roster.
  const adv=await openContext(browser,adviserName,staffPassword);
  await adv.page.goto('/academic/advisory');
  // The adviser's only year is preselected; choosing it again would clear the roster without reloading it.
  await expect(adv.page.getByRole('combobox',{name:/^Academic year/}).locator('option:checked')).toHaveText(yearLabel);
  for(const s of students)await expect(adv.page.getByText(`${s.first}`).first()).toBeVisible();

  // Registrar: INC case exists, scope shows 4 / 4 submitted, history shows a grade.
  const reg=await openContext(browser,registrarName,staffPassword);
  await reg.page.goto('/academic/incomplete-grades');await expect(reg.page.getByText('LIVE RECORDS')).toBeVisible();
  await reg.page.getByPlaceholder('Student, case, subject or teacher').fill(students[1].last);
  await expect(reg.page.getByText(/Showing 1 /)).toBeVisible();
  await reg.page.goto('/academic/finalize-grades');
  await reg.page.getByLabel('Academic year',{exact:true}).selectOption(yearLabel);
  await expect(reg.page.getByLabel('Section',{exact:true})).toHaveValue(new RegExp(sectionName));
  await expect(reg.page.getByText('4 / 4').first()).toBeVisible();
  await reg.page.goto('/academic/registrar-records');await reg.page.getByLabel('Find a student').fill(`${students[0].first} ${students[0].last}`);
  const student0=reg.page.getByRole('button').filter({hasText:students[0].last}).filter({hasText:students[0].first});
  await expect(student0).toHaveCount(1);   // wait for the debounced search
  await student0.click();
  await expect(reg.page.getByRole('heading',{name:new RegExp(students[0].last),level:2})).toBeVisible();
  await expect(reg.page.getByRole('cell',{name:/91/})).toBeVisible();

  // Applicants: every tab has this run's records, and each applicant still in progress has a next step.
  await reg.page.goto('/enrollment/queue');
  await reg.page.getByLabel('Term',{exact:true}).selectOption({label:`${yearLabel} / ${termName}`});
  for(const tab of ['All 9','Needs review 2','Pre-enlisted 2','Enrolled 4','Duplicates 1'])
    await expect(reg.page.getByRole('button',{name:tab,exact:true})).toBeVisible();
  const steps=['Review & pre-enlist','Review & pre-enlist','Open checklist','Record attendance','Resolve duplicate'];
  for(const [i,a] of pipeline.entries())await expect(reg.page.getByRole('link',{name:`${steps[i]}: ${a.first} ${a.last}`,exact:true})).toBeVisible();
  for(const c of [teach,adv,reg])expect(c.errors).toEqual([]);
  for(const c of [teach,adv,reg])await c.context.close();
});
