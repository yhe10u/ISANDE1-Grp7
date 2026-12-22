import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';

// Use only a dedicated disposable application: this test confirms and assigns it.
test('verify credentials, record attendance, confirm and allocate an enrollment',async({page})=>{
  test.skip(!process.env.ICI_LIVE_API||!process.env.ICI_TEST_USERNAME||!process.env.ICI_TEST_PASSWORD,'Requires an explicitly supplied disposable backend and administrator.');
  test.setTimeout(120000);
  let id=process.env.ICI_ENROLLMENT_APPLICATION_ID,nameForConfirmation='Ana Santos';
  if(!id){
    const login=await page.request.post('/api/auth/login',{data:{username:process.env.ICI_TEST_USERNAME,password:process.env.ICI_TEST_PASSWORD}});expect(login.status()).toBe(200);
    const headers={Authorization:`Bearer ${(await login.json()).accessToken}`};
    const refResponse=await page.request.get('/api/intake/reference-data',{headers});expect(refResponse.status()).toBe(200);const ref=await refResponse.json();
    const campus=ref.campuses[0],program=ref.programs.find(item=>item.code==='STEM');expect(campus).toBeTruthy();expect(program).toBeTruthy();
    const yearResponse=await page.request.post('/api/setup/academic-years',{headers,data:{label:`ENR-${randomUUID().slice(0,8)}`,startsOn:'2026-06-01',endsOn:'2027-05-31'}});expect(yearResponse.status()).toBe(201);const year=await yearResponse.json();
    const termResponse=await page.request.post('/api/setup/terms',{headers,data:{academicYearId:year.id,code:'S1',name:'Enrollment QA term',startsOn:'2026-06-01',endsOn:'2026-12-31'}});expect(termResponse.status()).toBe(201);const term=await termResponse.json();
    const firstName=`Ana${randomUUID().replace(/[^a-z]/g,'')}`;
    const created=await page.request.post('/api/intake/applications',{headers,data:{campusId:campus.id,termId:term.id,programId:program.id,category:'new',firstName,lastName:'Santos',birthDate:'2009-04-18',voucher:'QVR',track:'ACADEMIC',gradeLevel:'11',guardians:[]}});expect(created.status()).toBe(201);const app=await created.json();
    const reviewed=await page.request.post(`/api/intake/applications/${app.id}/review`,{headers,data:{version:app.version}});expect(reviewed.status()).toBe(200);id=String(app.id);nameForConfirmation=`${firstName} Santos`;
    const calendar=await page.request.put(`/api/enrollment/attendance-window?campusId=${campus.id}&termId=${term.id}`,{headers,data:{startsOn:'2026-06-01',endsOn:'2026-06-05',orientationStartsOn:null,orientationEndsOn:null,approvalNote:'Fictional isolated browser acceptance calendar',version:0}});expect(calendar.status()).toBe(200);
  }
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://fonts.googleapis.com/**',route=>route.abort());
  await page.route('https://fonts.gstatic.com/**',route=>route.abort());
  await page.goto(`/enrollment/requirements?applicationId=${id}`,{waitUntil:'domcontentloaded'});
  await page.getByLabel('Username',{exact:true}).fill(process.env.ICI_TEST_USERNAME);
  await page.getByLabel('Password',{exact:true}).fill(process.env.ICI_TEST_PASSWORD);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  // The retired Requirements URL (still used by notification links) survives sign-in and opens the applicant's checklist.
  await expect(page).toHaveURL(new RegExp(`/enrollment/queue\\?applicationId=${id}&tab=requirements$`));
  const drawer=page.getByRole('dialog',{name:nameForConfirmation,exact:true});
  await expect(drawer.getByRole('tab',{name:'Requirements',exact:true})).toHaveAttribute('aria-selected','true');
  for(const code of ['COMPLETION','FORM137','GOOD_MORAL','PSA']){
    await page.getByRole('button',{name:`Edit ${code}`,exact:true}).click();
    await page.getByLabel(`Status: ${code}`,{exact:true}).selectOption('submitted');
    await page.getByLabel(`Verification notes: ${code}`,{exact:true}).fill('Original document inspected during browser verification.');
    const saved=page.waitForResponse(response=>response.url().endsWith(`/requirements/${code}`)&&response.request().method()==='PUT');
    await page.getByRole('button',{name:`Save ${code}`,exact:true}).click();expect((await saved).status()).toBe(200);
    await expect(page.getByRole('button',{name:`Edit ${code}`,exact:true})).toBeVisible();
    await expect(page.getByText('Loading checklist…')).toHaveCount(0);
  }
  await expect(page.locator('.rq-progress').getByText('Complete',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Verification history'})).toBeVisible();
  await page.screenshot({path:'test-results/requirements-desktop.png',fullPage:true});
  await page.getByRole('link',{name:'Continue to attendance',exact:true}).click();
  await page.getByLabel('Attendance date',{exact:true}).fill('2026-06-01');
  await page.getByLabel('Attendance status',{exact:true}).selectOption('present');
  await page.getByRole('button',{name:'Save attendance',exact:true}).click();
  await expect(page.getByRole('button',{name:'Confirm enrollment',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Confirm enrollment',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText(nameForConfirmation);
  await page.getByRole('dialog').getByRole('button',{name:'Confirm enrollment',exact:true}).click();
  await expect(page.getByText('Enrollment confirmed',{exact:true})).toBeVisible();
  const token=await page.evaluate(()=>sessionStorage.getItem('ici_access_token'));
  const response=await page.request.get(`/api/applications/${id}/enrollment`,{headers:{Authorization:`Bearer ${token}`}});
  const detail=await response.json();expect(detail.enrollment.status).toBe('enrolled');
  await page.getByRole('link',{name:'Section Configuration',exact:true}).click();
  const form=page.getByRole('button',{name:'Create section',exact:true}).locator('..').locator('..');
  await form.getByLabel('Campus',{exact:true}).selectOption(String(detail.application.campusId));
  await form.getByLabel('Academic term',{exact:true}).selectOption(String(detail.application.termId));
  await form.getByLabel('Program / strand',{exact:true}).selectOption(String(detail.application.programId));
  const name=`STEM Browser ${Date.now()}`;
  await form.getByLabel('Section name',{exact:true}).fill(name);
  await form.getByLabel('Grade level',{exact:true}).fill('11');
  await form.getByLabel('Room',{exact:true}).fill('Room 204');
  await form.getByLabel('Maximum seats',{exact:true}).fill('1');
  await page.getByRole('button',{name:'Create section',exact:true}).click();
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  await page.goto(`/enrollment/enrolled?applicationId=${id}`,{waitUntil:'domcontentloaded'});
  // ICI2-100: choose the section card, then the single primary action. The screen then moves on to the next
  // student who needs a section, so reopen this one to check the placement.
  const card=page.locator('.pl-card').filter({hasText:name});
  await card.click();
  await page.getByRole('button',{name:`Place in ${name}`,exact:true}).click();
  await expect(page.getByText(`placed in ${name}.`)).toBeVisible();
  await page.goto(`/enrollment/enrolled?applicationId=${id}`,{waitUntil:'domcontentloaded'});
  await expect(card).toContainText('Current section');
  await expect(card).toContainText('1 of 1 seats used');
  await page.screenshot({path:'test-results/allocation-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(page.getByRole('button',{name:'Toggle navigation'})).toHaveAttribute('aria-expanded','false');
  await expect.poll(()=>page.locator('.sidebar').evaluate(node=>node.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  await page.screenshot({path:'test-results/allocation-mobile.png',fullPage:true,animations:'disabled'});
  expect(errors).toEqual([]);
});
