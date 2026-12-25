import {test,expect} from '@playwright/test';
import {live,password,openContext,must,seedClass,gradeEntryUrl} from './helpers/academic.js';

// Returned grades, final marks on official documents, and archiving a student, on a disposable live system.
const noOverflow=async page=>{
  await page.setViewportSize({width:375,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({width:1280,height:800});
};
const details=(page,id)=>page.goto(`/academic/registrar-records?studentId=${id}&tab=details`);

test('a returned class goes back to the teacher, and a final dropped mark reaches the document',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser),{reg,teacher}=f,person=f.people[0],row=`Grade for ${person.first} ${person.last}`;
  const teach=await openContext(browser,teacher.username,password),t=teach.page,r=reg.page;
  const submit=async()=>{await t.getByRole('button',{name:'Submit grades'}).click();await t.getByRole('button',{name:'Confirm',exact:true}).click();await expect(t.getByText(/^Grades submitted\./)).toBeVisible();};
  await t.goto(gradeEntryUrl(f));
  await t.getByRole('textbox',{name:row}).fill('58');await submit();

  await r.goto('/academic/finalize-grades');
  await r.getByLabel('Academic year',{exact:true}).selectOption(f.year.label);
  await expect(r.getByLabel('Section',{exact:true})).toHaveValue(new RegExp(f.section.name));
  await r.getByRole('button',{name:'Return Journey Mathematics to the teacher'}).click();
  const dialog=r.getByRole('dialog',{name:'Return grades to the teacher?'});
  await expect(dialog.getByRole('button',{name:'Return grades'})).toBeDisabled();
  await dialog.getByRole('textbox',{name:'What should the teacher correct?'}).fill('This student dropped the subject');
  await dialog.getByRole('button',{name:'Return grades'}).click();
  await expect(r.getByText('Journey Mathematics grades returned to Journey teacher, who was notified.')).toBeVisible();
  await expect(r.getByText('Returned to teacher',{exact:true})).toBeVisible();
  await expect(r.getByText('Returned to the teacher: Journey Mathematics')).toBeVisible();
  await noOverflow(r);

  // The teacher still has the submitted sheet open. The notice opens it again, now with the reason.
  await expect(t.getByRole('textbox',{name:row})).toBeDisabled();
  await t.reload();await t.goto('/academic/grade-entry');
  await t.getByRole('button',{name:/notifications/i}).first().click();
  await expect(t.getByText('Grades returned',{exact:true})).toBeVisible();
  await t.getByRole('link',{name:'Open',exact:true}).first().click();
  await expect(t.getByText('Reason: This student dropped the subject')).toBeVisible();
  await expect(t.getByRole('textbox',{name:row})).toHaveValue('58.00');
  await noOverflow(t);
  await t.getByRole('textbox',{name:row}).fill('DRP');await submit();
  await expect(t.getByText('Reason: This student dropped the subject')).toHaveCount(0);

  await r.reload();await r.getByLabel('Academic year',{exact:true}).selectOption(f.year.label);
  await r.getByRole('button',{name:'Approve Journey Mathematics'}).click();
  await expect(r.getByText('Journey Mathematics marked as Approved.')).toBeVisible();
  await expect(r.getByText('Submitted again: Journey Mathematics')).toBeVisible();
  await r.getByRole('button',{name:'Finalize grades'}).click();await r.getByRole('button',{name:'Confirm finalize'}).click();
  await expect(r.getByText(/^Grades finalized and locked/)).toBeVisible();

  const api=r.request,headers=reg.headers,program=(await must(await api.get('/api/intake/reference-data',{headers}),200)).programs.find(p=>p.code==='STEM');
  // One policy per campus, program and document type, so a second run on the same system uses the first one.
  const policies=await must(await api.get('/api/official-documents/policies',{headers}),200);
  if(!policies.some(p=>p.document_type==='TOR'&&p.campus_id===f.campus.id&&p.program_id===program.id&&p.approved_at)){
    const policy=await must(await api.post('/api/official-documents/policies',{headers,data:{campusId:f.campus.id,programId:program.id,documentType:'TOR',institutionName:'Fictional Test School',institutionAddress:'TEST DATA',signatories:'Fictional Registrar / Registrar',templateReference:'TEST LAYOUT',soRequired:false,soPrefix:'SO-',soMaxLength:40}}),201);
    await must(await api.post(`/api/official-documents/policies/${policy.id}/approve`,{headers,data:{version:policy.version,approvalReference:'FICTIONAL TEST ONLY'}}),200);
  }
  await r.goto('/documents/official');
  await r.getByLabel('Find a student').fill(person.last);await r.getByRole('button',{name:'Search',exact:true}).click();
  await r.getByRole('button',{name:new RegExp(person.last)}).first().click();
  await r.getByLabel('Document type').selectOption('TOR');
  await expect(r.getByText(/^DRP \(dropped\) for Journey Mathematics, Q1/)).toBeVisible();
  await expect(r.getByText('Ready to issue')).toBeVisible();
  await noOverflow(r);
  await r.getByRole('button',{name:'Issue document'}).click();await r.getByRole('button',{name:'Issue',exact:true}).click();
  await expect(r.getByText(/^Issued /).first()).toBeVisible();
  for(const c of [reg,teach,f.admin]){expect(c.errors).toEqual([]);await c.context.close();}
});

test('a student in use cannot be archived; one without a place can be archived and restored',async({browser})=>{
  test.skip(!live,'Requires a disposable backend and administrator.');test.setTimeout(240000);
  const f=await seedClass(browser),{reg}=f,r=reg.page,api=r.request,headers=reg.headers;
  const found=await must(await api.get(`/api/students?search=${f.people[0].last}`,{headers}),200),enrolled=found.items[0];
  // The seeded term must still run today for this rule to apply.
  const terms=await must(await api.get('/api/setup/terms',{headers:f.admin.headers}),200),term=terms.find(item=>item.id===f.term.id);
  await must(await f.admin.page.request.put(`/api/setup/terms/${term.id}`,{headers:f.admin.headers,data:{academicYearId:f.year.id,code:'J1',name:'Journey term',startsOn:'2026-06-01',endsOn:'2027-05-31',version:term.version}}),200);
  const archive=async reason=>{
    await r.getByRole('button',{name:'Archive student'}).click();
    const dialog=r.getByRole('dialog',{name:'Archive this student?'});
    await dialog.getByRole('textbox',{name:'Reason'}).fill(reason);await dialog.getByRole('button',{name:'Archive student'}).click();return dialog;
  };
  await details(r,enrolled.id);
  const refused=await archive('Left the school');
  await expect(refused.getByText(/Complete a withdrawal first/)).toBeVisible();
  await noOverflow(r);await refused.getByRole('button',{name:'Cancel'}).click();

  const own=await must(await api.get(`/api/students/${enrolled.id}`,{headers}),200);
  const other=await must(await api.post('/api/students',{headers,data:{campusId:own.campus_id,programId:own.program_id,voucherCode:'QVR',track:'ACADEMIC',firstName:'Quiet',lastName:`Leaver ${f.section.name.slice(-6)}`,birthDate:'2008-03-04',address:{},guardians:[{fullName:'Fictional Parent',relationship:'mother',primaryContact:true}],active:true}}),201);
  await details(r,other.id);
  await archive('Graduated');
  await expect(r.getByText('Student archived.')).toBeVisible();
  await expect(r.getByText(/Active → Archived/)).toBeVisible();await expect(r.getByText('Reason: Graduated')).toBeVisible();
  await expect(r.getByText('Archived',{exact:true}).first()).toBeVisible();
  await r.getByRole('button',{name:'Restore student'}).click();
  const back=r.getByRole('dialog',{name:'Restore this student?'});
  await back.getByRole('textbox',{name:'Reason'}).fill('Archived by mistake');await back.getByRole('button',{name:'Restore student'}).click();
  await expect(r.getByText('Student restored.')).toBeVisible();await expect(r.getByRole('button',{name:'Archive student'})).toBeVisible();
  for(const c of [reg,f.admin]){expect(c.errors).toEqual([]);await c.context.close();}
});
