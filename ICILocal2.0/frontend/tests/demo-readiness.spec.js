import {test,expect} from '@playwright/test';
import {writeFileSync} from 'node:fs';

// Demo-readiness audit: every role signs in, every sidebar screen is opened, and each is classified as
//   live (real workflow), placeholder (reserved route), mock (fictional/in-browser data) or denied.
// The pinned lists below are the *current known* state. The test fails when a screen changes class (for example a
// placeholder is built, or a live screen regresses), so the lists double as living documentation of demo scope.
const live=process.env.ICI_LIVE_API&&process.env.ICI_TEST_USERNAME&&process.env.ICI_TEST_PASSWORD;
const password=`Audit-Check-${Date.now()}-Aa1!`;

// Screens that fall through to the "Screen placeholder" card in App.jsx.
const PLACEHOLDER=new Set([
  '/enrollment/academic-records','/enrollment/reporting-monitoring','/academic/class-records','/academic/student-monitoring',
  '/academic/class-list','/academic/progress-reports','/reporting/guidance','/reporting/student-profiles','/reporting/reports',
  '/academic/withdrawal-approvals','/cashiering/students','/cashiering/clearances','/administration/system-settings','/administration/audit-log',
]);
// Screens that render, but on fictional in-browser data rather than the live API.
// (None at present: Grade Finalization and Grade Approvals now use the live API.)
const MOCK=new Set([]);

const ROLES=[
  ['ROLE_REGISTRAR','Registrar'],['ROLE_PRINCIPAL','Principal'],['ROLE_ADVISER','Adviser'],['ROLE_TEACHER','Teacher'],
  ['ROLE_GUIDANCE','Guidance'],['ROLE_CASHIER_REF','Cashier reference'],['ROLE_ADMIN','Administrator'],
];

function classify(text){
  if(/Access denied/i.test(text))return 'denied';
  if(/Screen placeholder/i.test(text))return 'placeholder';
  if(/MOCK DATA/i.test(text)||/GCR-2026-01\d\d/.test(text))return 'mock';
  return 'live';
}

test('every role can open each of its screens; unfinished and mock screens are exactly the known set',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(300000);
  const ctx=await browser.newContext({baseURL:test.info().project.use.baseURL});
  await ctx.route('https://fonts.googleapis.com/**',r=>r.abort());await ctx.route('https://fonts.gstatic.com/**',r=>r.abort());
  const admin=await ctx.newPage();admin.setDefaultTimeout(15000);
  await admin.goto('/sign-in');await admin.getByLabel('Username',{exact:true}).fill(process.env.ICI_TEST_USERNAME);await admin.getByLabel('Password',{exact:true}).fill(process.env.ICI_TEST_PASSWORD);
  await admin.getByRole('button',{name:'Sign in',exact:true}).click();await expect(admin.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
  const headers={Authorization:`Bearer ${await admin.evaluate(()=>sessionStorage.getItem('ici_access_token'))}`};
  const reference=await (await admin.request.get('/api/admin/accounts/reference-data',{headers})).json();const campus=reference.campuses[0];

  const report={};const problems=[];
  for(const [role,label] of ROLES){
    const username=`audit_${role.toLowerCase()}_${Date.now()}`;
    const created=await admin.request.post('/api/admin/accounts',{headers,data:{username,email:`${username}@example.invalid`,fullName:`Audit ${label}`,password,role,campusIds:[campus.id]}});
    expect(created.status(),await created.text()).toBe(201);
    const context=await browser.newContext({baseURL:test.info().project.use.baseURL,viewport:{width:1440,height:1000}});
    await context.route('https://fonts.googleapis.com/**',r=>r.abort());await context.route('https://fonts.gstatic.com/**',r=>r.abort());
    const page=await context.newPage();page.setDefaultTimeout(15000);
    page.on('pageerror',e=>problems.push(`${label}: page error ${e.message}`));
    page.on('response',r=>{if(r.url().includes('/api/')&&r.status()>=500)problems.push(`${label}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);});
    await page.goto('/sign-in');await page.getByLabel('Username',{exact:true}).fill(username);await page.getByLabel('Password',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
    const hrefs=[...new Set(await page.getByRole('navigation').getByRole('link').evaluateAll(links=>links.map(a=>a.getAttribute('href'))))].filter(h=>h&&h.startsWith('/'));
    expect(hrefs.length,`${label} should have navigation`).toBeGreaterThan(0);
    report[label]={};
    for(const href of hrefs){
      await page.goto(href);await expect(page.locator('h1').first()).toBeVisible();
      await page.waitForLoadState('networkidle').catch(()=>{});
      const text=await page.locator('main, [role=main], body').first().innerText();
      const kind=classify(text);report[label][href]=kind;
      const expected=PLACEHOLDER.has(href)?'placeholder':MOCK.has(href)?'mock':'live';
      if(kind!==expected)problems.push(`${label} ${href}: expected ${expected}, rendered ${kind}`);
      // A screen must never leave the user on a blank error state or horizontal overflow at desktop width.
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))problems.push(`${label} ${href}: horizontal overflow at 1440px`);
      await page.setViewportSize({width:390,height:844});
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))problems.push(`${label} ${href}: horizontal overflow at 390px`);
      await page.setViewportSize({width:1440,height:1000});
    }
    await context.close();
  }
  await ctx.close();
  writeFileSync('test-results/demo-readiness-report.json',JSON.stringify(report,null,2));
  expect(problems).toEqual([]);
});
