import {test,expect} from '@playwright/test';
import {gradeEntryUrl,live,must,openContext,password,seedClass} from './helpers/academic.js';

test.skip(!live,'Requires an explicitly selected disposable live test backend.');

// A student placed after the class exists, and after its grades were submitted, still ends up graded.
test('a late enrollee is flagged, added to the roster, graded and submitted',async({browser})=>{
  test.setTimeout(120000);
  const f=await seedClass(browser,{students:2});
  const [early,late]=f.people;const page=f.reg.page,h=f.reg.headers,scope=`academicYearId=${f.year.id}&termId=${f.term.id}`;

  // Take the second student back out, so they can be placed late through the screen.
  await must(await page.request.delete(`/api/academic/class-offerings/${f.classId}/members/${late.enrollmentId}?${scope}`,{headers:h}),200);
  const list=await must(await page.request.get(`/api/enrollment/applications?status=enrolled&termId=${f.term.id}&page=0&size=25`,{headers:h}),200);
  const app=list.items.find(row=>row.name===`${late.first} ${late.last}`);expect(app).toBeTruthy();
  const detail=await must(await page.request.get(`/api/applications/${app.id}/enrollment`,{headers:h}),200);
  await must(await page.request.put(`/api/enrollments/${late.enrollmentId}/section`,{headers:h,data:{sectionId:null,version:detail.enrollment.version}}),200);

  const teacher=await openContext(browser,f.teacher.username,password);
  await teacher.page.goto(gradeEntryUrl(f));
  await teacher.page.getByLabel(`Grade for ${early.first} ${early.last}`).fill('88');
  await teacher.page.getByRole('button',{name:'Submit grades'}).click();
  await teacher.page.getByRole('dialog').getByRole('button',{name:'Confirm'}).click();
  await expect(teacher.page.getByText('Submitted · read-only')).toBeVisible();

  // A second class of the section, created while the student has no section.
  const subject=await must(await f.admin.page.request.post('/api/setup/subjects',{headers:f.admin.headers,data:{code:`K${Date.now()}`.slice(0,12),name:'Journey Science',units:1,active:true}}),201);
  await must(await page.request.post('/api/academic/class-offerings',{headers:h,data:{academicYearId:f.year.id,termId:f.term.id,sectionId:f.section.id,subjectId:subject.id,teacherId:f.teacher.id}}),201);

  await page.goto(`/enrollment/enrolled?applicationId=${app.id}`);
  await page.locator('.pl-card').filter({hasText:f.section.name}).click();
  await page.getByRole('button',{name:`Place in ${f.section.name}`}).click();
  await expect(page.getByText(`${late.first} ${late.last} is not on 2 class rosters in ${f.section.name} yet.`)).toBeVisible();
  await page.getByRole('link',{name:'Open Teacher & Adviser Assignments'}).click();

  await expect(page.getByText('1 student not on every roster')).toBeVisible();
  await page.getByRole('button',{name:`Add late students to the ${f.section.name} rosters`}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Add to rosters'}).click();
  await expect(page.getByText(`${f.section.name}: 2 class rosters updated.`)).toBeVisible();
  await expect(page.getByText('1 student not on every roster')).toHaveCount(0);

  await page.getByRole('button',{name:`open roster for ${f.section.name} ${f.subject.code}`}).click();
  const drawer=page.getByRole('dialog',{name:`Roster: ${f.section.name} ${f.subject.code}`});
  await expect(drawer.getByText('Has submitted grades')).toBeVisible();
  await drawer.getByRole('button',{name:`Remove ${late.first} ${late.last}`}).click();
  const confirm=page.getByRole('dialog',{name:/^Remove /});await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');await expect(confirm).toHaveCount(0);await expect(drawer).toBeVisible();
  await drawer.getByRole('button',{name:`Remove ${late.first} ${late.last}`}).click();
  await confirm.getByRole('button',{name:'Remove student'}).click();
  await expect(drawer.getByText(`${late.first} ${late.last} removed from ${f.section.name} ${f.subject.code}.`)).toBeVisible();
  await drawer.getByRole('button',{name:`Put back ${late.first} ${late.last}`}).click();
  await expect(drawer.getByText(`${late.first} ${late.last} added to ${f.section.name} ${f.subject.code}.`)).toBeVisible();
  expect(await drawer.evaluate(node=>node.getBoundingClientRect().width)).toBe(560);
  await page.setViewportSize({width:390,height:844});
  expect(await drawer.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await drawer.getByRole('button',{name:'Close'}).click();

  // The submitted grade stays closed while the late student is graded.
  await teacher.page.goto(gradeEntryUrl(f));
  await expect(teacher.page.getByLabel(`Grade for ${early.first} ${early.last}`)).toBeDisabled();
  await teacher.page.getByLabel(`Grade for ${late.first} ${late.last}`).fill('79');
  await teacher.page.getByRole('button',{name:'Submit grades'}).click();
  await teacher.page.getByRole('dialog').getByRole('button',{name:'Confirm'}).click();
  await expect(teacher.page.getByText('Submitted · read-only')).toBeVisible();
  await expect(teacher.page.getByLabel(`Grade for ${early.first} ${early.last}`)).toHaveValue('88.00');
  await expect(teacher.page.getByLabel(`Grade for ${late.first} ${late.last}`)).toHaveValue('79.00');
  expect(teacher.errors.concat(f.reg.errors)).toEqual([]);
  for(const context of [teacher,f.reg,f.admin])await context.context.close();
});
