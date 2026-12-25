import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {EnrollmentWorkspace} from '../enrollment/EnrollmentScreens.jsx';
import ApplicantsScreen from '../enrollment/ApplicantsScreen.jsx';
import {apiRequest} from '../api.js';
vi.mock('../api.js',()=>({apiRequest:vi.fn()}));
const catalogs={campuses:[{id:1,name:'Iligan Main'}],terms:[{id:2,name:'Semester 1',academicYear:'2026-2027'}],programs:[{id:3,code:'STEM',name:'STEM',category:'SHS'}],vouchers:[{code:'QVR',name:'QVR'}]};
const row={id:10,applicationNumber:'APP-10',firstName:'Ana',lastName:'Santos',name:'Ana Santos',status:'submitted',requirementsStatus:'Pending',program:'STEM'};
let data;
beforeEach(()=>{
 HTMLDialogElement.prototype.showModal=function(){this.open=true;};HTMLDialogElement.prototype.close=function(){this.open=false;};
 data={...row,profile:{guardians:[{fullName:'Maria Santos',relationship:'mother',phone:'09912345678'}]},workflow:{application:{id:10,name:'Ana Santos'},checklist:{applicationId:10,studentId:null,summary:{overallStatus:'Pending',submitted:0,mandatoryTotal:1,missing:0,invalid:0},items:[{code:'PSA',name:'PSA Birth Certificate',mandatory:true,status:'pending',version:0}]}}};
 apiRequest.mockImplementation(async(path,options={})=>{
  if(options.method==='POST')return data;
  if(path.endsWith('/reference-data'))return catalogs;
  if(path==='/api/intake/statistics')return {total:1,submitted:1,preEnlisted:0,duplicates:0,enrolled:0,pendingRequirements:3};
  if(path.startsWith('/api/enrollment/applications?'))return {items:[row],total:1};
  if(path==='/api/intake/applications/10')return data;
  if(path.includes('/requirements/audit'))return {items:[],total:0};
  if(options.method==='PUT')return {};
  throw new Error(`Unexpected ${path}`);
 });
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
function show(screenName){render(<MemoryRouter initialEntries={['/enrollment/intake']}><EnrollmentWorkspace screen={screenName}/></MemoryRouter>);}
function showList(path='/enrollment/queue'){render(<MemoryRouter initialEntries={[path]}><ApplicantsScreen/></MemoryRouter>);}
const sent=(check)=>apiRequest.mock.calls.some(([path])=>path.startsWith('/api/enrollment/applications?')&&check(new URLSearchParams(path.split('?')[1])));
async function fillIntake(){
 await screen.findByLabelText(/First name/);
 for(const [label,value] of [[/First name/,'Ana'],[/Last name/,'Santos'],[/Date of birth/,'2009-01-01'],[/Applicant category/,'new'],[/Preferred campus/,'1'],[/Academic term/,'2'],[/^Program/,'SHS'],[/^Track/,'ACADEMIC'],[/Strand \/ specialization/,'STEM'],[/Grade level/,'11'],[/Voucher classification/,'QVR']])fireEvent.change(screen.getByLabelText(label),{target:{value}});
}
it('submits Pauline’s form with numeric catalog IDs, optional LRN and multiple guardians',async()=>{
 show('intake');await fillIntake();fireEvent.change(screen.getByLabelText('Full name'),{target:{value:'Maria Santos'}});fireEvent.change(screen.getByLabelText('Relationship'),{target:{value:'mother'}});
 fireEvent.click(screen.getByRole('button',{name:'Add another parent / guardian'}));
 fireEvent.change(screen.getAllByLabelText('Full name')[1],{target:{value:'Juan Santos'}});fireEvent.change(screen.getAllByLabelText('Relationship')[1],{target:{value:'father'}});
 fireEvent.click(screen.getByRole('button',{name:'Add applicant to queue'}));
 await waitFor(()=>expect(apiRequest.mock.calls.some(([path,options])=>path==='/api/intake/applications'&&options?.method==='POST')).toBe(true));
 const [,options]=apiRequest.mock.calls.find(([path,options])=>path==='/api/intake/applications'&&options?.method==='POST');
 expect(JSON.parse(options.body)).toMatchObject({campusId:1,termId:2,programId:3,category:'new',track:'ACADEMIC',lrn:null,gradeLevel:'11',guardians:[{fullName:'Maria Santos'},{fullName:'Juan Santos'}]});
});
it('keeps the intake draft when the service rejects a submission',async()=>{
 const original=apiRequest.getMockImplementation();apiRequest.mockImplementation((path,options)=>options?.method==='POST'?Promise.reject(new Error('Service unavailable; retry.')):original(path,options));
 show('intake');await fillIntake();fireEvent.click(screen.getByRole('button',{name:'Add applicant to queue'}));await screen.findByRole('alert');expect(screen.getByLabelText(/First name/)).toHaveValue('Ana');expect(screen.getByRole('button',{name:'Add applicant to queue'})).toBeEnabled();
});
it('loads the persistent queue and applies server-side campus filters',async()=>{
 showList();await screen.findByText('Santos, Ana');expect(screen.queryByText('APP-10')).not.toBeInTheDocument();await screen.findByRole('option',{name:'Iligan Main'});fireEvent.change(screen.getByLabelText('Campus'),{target:{value:'1'}});
 await waitFor(()=>expect(sent(p=>p.get('campusId')==='1')).toBe(true));
});
it('uses the persisted checklist in Pauline’s dialog and preserves notes after a conflict',async()=>{
 showList('/enrollment/queue?applicationId=10&tab=requirements');
 fireEvent.click(await screen.findByRole('button',{name:'Edit PSA'}));await screen.findByLabelText('Verification notes: PSA');const original=apiRequest.getMockImplementation();apiRequest.mockImplementation((path,options)=>options?.method==='PUT'?Promise.reject(new Error('Version conflict; reload.')):original(path,options));
 fireEvent.change(screen.getByLabelText('Verification notes: PSA'),{target:{value:'Keep my note'}});fireEvent.click(screen.getByRole('button',{name:'Save PSA'}));await screen.findByRole('alert');expect(screen.getByLabelText('Verification notes: PSA')).toHaveValue('Keep my note');
});
it('shows intake guardian contacts before a student record exists and does not simulate sending',async()=>{
 showList('/enrollment/queue?applicationId=10&tab=requirements');
 fireEvent.click(await screen.findByRole('button',{name:'Contact for follow-up'}));await screen.findByText('Maria Santos');expect(screen.getByText(/09912345678/)).toBeInTheDocument();expect(screen.queryByRole('button',{name:/Send/})).not.toBeInTheDocument();
 expect(apiRequest.mock.calls.every(([,options])=>!options?.method||options.method==='GET')).toBe(true);
});
it('filters the queue by academic term as required by the demo checklist',async()=>{
 showList();await screen.findByRole('option',{name:'2026-2027 / Semester 1'});
 fireEvent.change(screen.getByLabelText('Term'),{target:{value:'2'}});
 await waitFor(()=>expect(sent(p=>p.get('termId')==='2')).toBe(true));
});
it('combines campus, term and completeness filters',async()=>{
 showList();await screen.findByRole('option',{name:'2026-2027 / Semester 1'});
 fireEvent.change(screen.getByLabelText('Campus'),{target:{value:'1'}});fireEvent.change(screen.getByLabelText('Term'),{target:{value:'2'}});fireEvent.change(screen.getByLabelText('Documents'),{target:{value:'Incomplete'}});
 await waitFor(()=>expect(sent(p=>p.get('campusId')==='1'&&p.get('termId')==='2'&&p.get('requirementsStatus')==='Incomplete')).toBe(true));
});
it('opens the list already filtered to open credentials',async()=>{
 showList('/enrollment/queue?requirements=open');
 await screen.findByText('Santos, Ana');
 expect(screen.getByLabelText('Documents')).toHaveValue('Open');
 await waitFor(()=>expect(sent(p=>p.get('requirementsStatus')==='Open')).toBe(true));
});
function showDetails(){render(<MemoryRouter initialEntries={['/enrollment/applicants/10']}><EnrollmentWorkspace screen="details"/></MemoryRouter>);}
const valueOf=label=>screen.getByText(label).parentElement;
it('shows the suffix, address and guardians the family gave until the application is linked',async()=>{
 data.profile={...data.profile,suffix:'Jr.',address:{street:'Purok 1',barangay:'Tibanga',city:'Iligan',province:'Lanao del Norte'}};
 showDetails();await screen.findByRole('heading',{name:'Personal information'});
 expect(valueOf('Suffix')).toHaveTextContent('Jr.');expect(valueOf('Home address')).toHaveTextContent('Purok 1, Tibanga, Iligan, Lanao del Norte');
 expect(valueOf('Parent / guardian contacts')).toHaveTextContent('Maria Santos (Mother, 09912345678)');
});
it('shows the corrected student record once the application is linked',async()=>{
 const usual=apiRequest.getMockImplementation();
 apiRequest.mockImplementation(async(path,options)=>path==='/api/students/7'?{id:7,suffix:null,sex:'Female',address:{street:'New Street',city:'Bugo'},guardians:[{full_name:'Corrected Guardian',relationship:'aunt',phone:null,is_primary:true}]}:usual(path,options));
 data={...data,studentId:7,status:'pre_enlisted',profile:{...data.profile,suffix:'Jr.',sex:'Male',address:{street:'Purok 1'}}};
 showDetails();
 await waitFor(()=>expect(valueOf('Home address')).toHaveTextContent('New Street, Bugo'));
 expect(valueOf('Suffix')).toHaveTextContent('Not provided');expect(valueOf('Sex')).toHaveTextContent('Female');
 expect(valueOf('Parent / guardian contacts')).toHaveTextContent('Corrected Guardian (Aunt, primary contact)');expect(valueOf('Parent / guardian contacts')).not.toHaveTextContent('Maria Santos');
});
const linkTo=(student,profile)=>{
 const usual=apiRequest.getMockImplementation();
 apiRequest.mockImplementation(async(path,options)=>path==='/api/students/7'?{id:7,first_name:'Ana',last_name:'Santos',suffix:null,sex:null,address:{},guardians:[],...student}:usual(path,options));
 data={...data,studentId:7,profile};
};
const given=()=>screen.queryByText(/The application gave details that differ/);
it('says what the application gave when the linked student record differs, with a link to correct it',async()=>{
 linkTo({suffix:null,address:{street:'New Street',city:'Bugo'},guardians:[{full_name:'Maria Santos',relationship:'mother',phone:'09110000000'},{full_name:'Jose Santos',relationship:'father',phone:null}]},
  {suffix:'Jr.',address:{street:'Purok 1',barangay:'Tibanga',city:'Iligan',province:'Lanao del Norte'},guardians:[{fullName:'Maria Santos',relationship:'mother',phone:'09912345678'},{fullName:'Jose Santos',relationship:'father',phone:null}]});
 showDetails();await waitFor(()=>expect(given()).toBeInTheDocument());
 const items=[...given().parentElement.querySelectorAll('li')].map(item=>item.textContent);
 expect(items).toEqual(['Suffix: Jr.','Home address: Purok 1, Tibanga, Iligan, Lanao del Norte','Parent or guardian: Maria Santos (Mother, 09912345678)']);
 expect(screen.getByRole('link',{name:'Academic History, Details'})).toHaveAttribute('href','/academic/registrar-records?studentId=7&tab=details');
 expect(valueOf('Suffix')).toHaveTextContent('Not provided');
});
it('does not present copied values as an answer of the family when staff moved the student to a new term',async()=>{
 linkTo({sex:'Female'},{sex:'Male',suffix:'Jr.',reenrolledFrom:{enrollmentId:4,termId:2}});
 showDetails();await waitFor(()=>expect(valueOf('Sex')).toHaveTextContent('Female'));
 expect(given()).not.toBeInTheDocument();
});
it('does not point out spelling of the same values, blanks, or a suffix that acceptance leaves out',async()=>{
 linkTo({last_name:'Dela Cruz Jr.',sex:'Female',address:{street:'Purok 1',barangay:'Tibanga',city:'Iligan',province:'Lanao del Norte',postalCode:'9200'},guardians:[{full_name:'Maria  Santos',relationship:'Mother',phone:'+63 991 234 5678'}]},
  {suffix:'JR',sex:'female',address:{street:'purok 1',barangay:'Tibanga ',city:'Iligan',province:null},guardians:[{fullName:'Maria Santos',relationship:'mother',phone:'09912345678'}]});
 showDetails();await waitFor(()=>expect(valueOf('Sex')).toHaveTextContent('Female'));
 expect(given()).not.toBeInTheDocument();
 cleanup();linkTo({},{suffix:'N/A'});
 showDetails();await waitFor(()=>expect(valueOf('Suffix')).toHaveTextContent('Not provided'));
 expect(given()).not.toBeInTheDocument();
});
