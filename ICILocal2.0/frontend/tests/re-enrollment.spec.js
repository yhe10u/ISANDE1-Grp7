import {test,expect} from '@playwright/test';
import {live,must,seedClass} from './helpers/academic.js';

// Moves one seeded section to the next semester through the real screens. Creates fictional records on a disposable backend.
test('a registrar moves a section, confirms arrivals and gives back a place',async({browser})=>{
  test.skip(!live,'Set ICI_LIVE_API and test credentials for a disposable backend.');
  test.setTimeout(180000);
  const f=await seedClass(browser,{students:3});
  const {page,headers}=f.reg,api=page.request,day=offset=>{const d=new Date();d.setDate(d.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  const next=await must(await f.admin.page.request.post('/api/setup/terms',{headers:f.admin.headers,data:{academicYearId:f.year.id,code:'J2',name:'Journey second',startsOn:'2027-01-01',endsOn:'2027-05-31'}}),201);
  const section=await must(await api.post('/api/sections',{headers,data:{campusId:f.campus.id,termId:next.id,programId:f.section.programId,name:f.section.name,gradeLevel:'11',capacity:2,room:'J-102'}}),201);
  await must(await api.put(`/api/enrollment/attendance-window?campusId=${f.campus.id}&termId=${next.id}`,{headers,data:{startsOn:day(-1),endsOn:day(0),approvalNote:'Journey dates',version:0}}),200);
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.goto('/enrollment/re-enrollment');
  await page.getByLabel('Campus',{exact:true}).selectOption(String(f.campus.id));
  await page.getByLabel('Old term').selectOption(String(f.term.id));
  await page.getByLabel('New term',{exact:true}).selectOption(String(next.id));
  await expect(page.getByLabel('New section')).toHaveValue('same_name');
  await page.getByRole('button',{name:'Show students'}).click();
  await expect(page.getByRole('table',{name:'Ready'}).getByRole('row')).toHaveCount(4);
  await expect(page.getByText(`${section.name} is short of 1 seat.`)).toBeVisible();
  await page.setViewportSize({width:390,height:844});await noOverflow();await page.setViewportSize({width:1280,height:800});
  await page.getByRole('button',{name:'Move 3 students'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Move 3 students'}).click();
  await expect(page.getByText('3 places are held.')).toBeVisible();

  await page.getByRole('tab',{name:'Confirm arrivals'}).click();
  const panel=page.getByRole('tabpanel',{name:'Confirm arrivals'});
  await panel.getByLabel('Campus',{exact:true}).selectOption(String(f.campus.id));
  await panel.getByLabel('Term',{exact:true}).selectOption(String(next.id));
  await panel.getByLabel('Section',{exact:true}).selectOption({label:section.name});
  await expect(panel.getByRole('table').getByRole('row')).toHaveCount(3);
  await page.setViewportSize({width:390,height:844});await noOverflow();await page.setViewportSize({width:1280,height:800});
  const [arrived,absent]=[...f.people].sort((a,b)=>a.last.localeCompare(b.last));
  await panel.getByRole('row',{name:new RegExp(arrived.last)}).getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Confirm 1 student'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Confirm present students'}).click();
  await expect(panel.getByText('1 student confirmed.')).toBeVisible();
  await expect(panel.getByRole('table').getByRole('row')).toHaveCount(2);
  await panel.getByRole('row',{name:new RegExp(absent.last)}).getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Give back 1 place'}).click();
  await page.getByRole('dialog').getByLabel('Reason').fill('Journey no-show');
  await page.getByRole('dialog').getByRole('button',{name:'Give back',exact:true}).click();
  await expect(panel.getByText('1 student gave back a place.')).toBeVisible();

  const placed=await must(await api.get(`/api/enrollment/applications?termId=${next.id}&status=enrolled&placement=placed`,{headers}),200);
  expect(placed.items.map(row=>[row.lastName,row.section])).toEqual([[arrived.last,section.name]]);
  await page.reload();
  await page.getByLabel('Campus',{exact:true}).selectOption(String(f.campus.id));
  await page.getByLabel('Old term').selectOption(String(f.term.id));
  await page.getByLabel('New term',{exact:true}).selectOption(String(next.id));
  await page.getByRole('button',{name:'Show students'}).click();
  // One held without a section, one confirmed; the one who gave the place back can move again.
  await expect(page.getByRole('button',{name:/^Already done ?2$/})).toBeVisible();
  await expect(page.getByRole('table',{name:'Ready'}).getByRole('row',{name:new RegExp(absent.last)})).toBeVisible();
  expect(f.reg.errors).toEqual([]);
  await f.admin.context.close();await f.reg.context.close();
});
