import {useEffect,useMemo,useRef,useState} from 'react';
import {Failure} from '../EnrollmentWorkspace.jsx';
import {loadAdvisoryCatalog,loadAdvisoryRoster} from './advisoryRoster.js';
import './advisory.css';
const val=value=>value==null?'':String(value);
function RecordStatus({value}){const complete=['Complete','Enrolled'].includes(value),warning=['Incomplete','Pending','Pre-enlisted'].includes(value);return <span className={`advisory-record-status${complete?' is-complete':warning?' is-warning':''}`}><span aria-hidden="true">{complete?'✓':warning?'!':'—'}</span>{value||'Not recorded'}</span>;}
export default function AdvisoryClass(){
 const [catalog,setCatalog]=useState({years:[],terms:[]}),[filters,setFilters]=useState({academicYearId:'',termId:''});
 const [data,setData]=useState(null),[sectionId,setSectionId]=useState(''),[search,setSearch]=useState(''),[status,setStatus]=useState('all');
 const [contact,setContact]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(true),[retry,setRetry]=useState(0);
 const tabs=useRef({});
 useEffect(()=>{
  let active=true;setLoading(true);setError('');
  loadAdvisoryCatalog().then(result=>{if(!active)return;const years=result?.years||[],terms=result?.terms||[];setCatalog({years,terms});setFilters(current=>{const year=years.some(item=>val(item.id)===current.academicYearId)?current.academicYearId:val(years[0]?.id);const valid=terms.filter(term=>val(term.academic_year_id??term.academicYearId)===year);return {academicYearId:year,termId:valid.some(item=>val(item.id)===current.termId)?current.termId:val(valid[0]?.id)};});if(!years.length||!terms.some(term=>val(term.academic_year_id??term.academicYearId)===val(years[0]?.id)))setLoading(false);}).catch(e=>{if(active){setError(e.message);setLoading(false);}});
  return()=>{active=false;};
 },[retry]);
 useEffect(()=>{
  if(!filters.academicYearId||!filters.termId){setData(null);return;}
  const controller=new AbortController();let active=true;setLoading(true);setError('');setData(null);setContact('');
  loadAdvisoryRoster({...filters,signal:controller.signal}).then(result=>{if(!active)return;const sections=result?.sections||[];setData({...result,sections});setSectionId(current=>sections.some(item=>val(item.id)===current)?current:val(sections[0]?.id));}).catch(e=>{if(active&&e.name!=='AbortError'&&e.name!=='CanceledError'){setData(null);setError(e.message);}}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;controller.abort();};
 },[filters.academicYearId,filters.termId,retry]);
 const terms=useMemo(()=>catalog.terms.filter(t=>val(t.academic_year_id??t.academicYearId)===filters.academicYearId),[catalog,filters.academicYearId]);
 const section=data?.sections.find(item=>val(item.id)===sectionId),students=section?.students||[];
 const complete=students.filter(student=>student.requirementsStatus==='Complete').length;
 const filtered=students.filter(student=>`${student.name} ${student.studentNumber}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())&&(status==='all'||(status==='complete'?student.requirementsStatus==='Complete':student.requirementsStatus!=='Complete')));
 function updateYear(value){setData(null);setContact('');setFilters({academicYearId:value,termId:val(catalog.terms.find(t=>val(t.academic_year_id??t.academicYearId)===value)?.id)});}
 function changeStatus(value,focus=false){setStatus(value);setContact('');if(focus)tabs.current[value]?.focus();}
 const filtersList=[['all','All students',students.length],['complete','Credentials complete',complete],['needs','Needs credentials',students.length-complete]];
 function tabKey(event,index){let next;if(event.key==='ArrowRight')next=(index+1)%3;else if(event.key==='ArrowLeft')next=(index+2)%3;else if(event.key==='Home')next=0;else if(event.key==='End')next=2;if(next!==undefined){event.preventDefault();changeStatus(filtersList[next][0],true);}}
 return <div className="academic-workspace advisory-workspace">
  <header className="page-heading advisory-heading"><p className="eyebrow">Academic records</p><h1>Advisory Class</h1><p>Review enrollment and credential status for your assigned section.</p></header>
  <Failure error={error} reload={()=>{setRetry(value=>value+1);}}/>
  <section className="advisory-context" aria-label="Academic context"><div className="advisory-filter-grid">
   <label><span>Academic year</span><select value={filters.academicYearId} onChange={e=>updateYear(e.target.value)} disabled={loading}>{catalog.years.map(year=><option key={year.id} value={year.id}>{year.label}</option>)}</select></label>
   <label><span>Term</span><select value={filters.termId} onChange={e=>{setData(null);setContact('');setFilters(current=>({...current,termId:e.target.value}));}} disabled={loading}>{terms.map(term=><option key={term.id} value={term.id}>{term.name} ({term.code})</option>)}</select></label>
   {!!data?.sections.length&&<label><span>Section</span><select value={sectionId} onChange={e=>{setSectionId(e.target.value);setSearch('');setStatus('all');setContact('');}} disabled={loading}>{data.sections.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
  </div></section>
  {loading&&<p role="status">Loading advisory roster…</p>}
  {!loading&&!error&&!filters.termId&&<div className="advisory-empty"><h2>No academic term available</h2><p>Ask the Registrar to configure an academic year and term.</p></div>}
  {!loading&&!error&&data&&!section&&<div className="advisory-empty"><h3>No advisory section assigned</h3><p>You are not assigned as Teacher Adviser to a section in this term. Contact the registrar if this is unexpected.</p></div>}
  {!loading&&!error&&section&&<>
   <section className="advisory-overview" aria-label="Advisory section information"><strong>{section.name}</strong><span>{section.gradeLevel}{section.room?` · ${/^room\b/i.test(section.room)?section.room:`Room ${section.room}`}`:''}</span><span>Adviser <b>{data.adviser?.name||'Authenticated adviser'}</b></span><span className="advisory-read-only">Read-only</span></section>
   <div className="advisory-roster-toolbar"><div className="advisory-status-tabs" role="tablist" aria-label="Credential status">{filtersList.map(([id,label,count],index)=><button type="button" key={id} role="tab" id={`advisory-tab-${id}`} aria-controls="advisory-roster" aria-selected={status===id} tabIndex={status===id?0:-1} ref={node=>{tabs.current[id]=node;}} onClick={()=>changeStatus(id)} onKeyDown={event=>tabKey(event,index)}>{label} <span>{count}</span></button>)}</div><label className="advisory-search"><span className="advisory-sr-only">Search students</span><input type="search" value={search} maxLength={150} onChange={e=>{setSearch(e.target.value);setContact('');}} placeholder="Search student name or number"/></label></div>
   <section className="advisory-roster-panel" id="advisory-roster" role="tabpanel" aria-labelledby={`advisory-tab-${status}`}>
    <h2 id="advisory-roster-title">Student roster <span className="advisory-student-count">({students.length})</span></h2>
    {students.length===0?<div className="advisory-empty"><h3>No assigned students</h3><p>This adviser has no students in the assigned section.</p></div>:!filtered.length?<div className="advisory-empty"><h3>No matching students</h3><p>Try a different name, student number or credential filter.</p></div>:<div className="advisory-table-scroll" tabIndex={0} role="region" aria-label="Student roster, scroll horizontally if needed"><table className="advisory-table"><thead><tr><th scope="col">No.</th><th scope="col">Student</th><th scope="col">Enrollment</th><th scope="col">Credentials</th><th scope="col">Contact</th></tr></thead><tbody>{filtered.map(student=><tr key={student.studentNumber}>
      <td className="advisory-row-number">{students.indexOf(student)+1}</td><th scope="row"><strong>{student.name}</strong><small>{student.studentNumber}</small></th><td><RecordStatus value={student.enrollmentStatus}/></td><td><RecordStatus value={student.requirementsStatus}/></td><td><button type="button" className="advisory-contact-button" aria-expanded={contact===student.studentNumber} aria-label={`${contact===student.studentNumber?'Hide':'View'} contact for ${student.name}`} onClick={()=>setContact(current=>current===student.studentNumber?'':student.studentNumber)}>{contact===student.studentNumber?'Hide contact':'View contact'} <span aria-hidden="true">›</span></button>{contact===student.studentNumber&&<p className="advisory-contact-number">{student.contactNumber||'Not recorded'}</p>}</td>
     </tr>)}</tbody></table></div>}
    <div className="advisory-roster-footer"><span>{filtered.length?`1–${filtered.length} of ${filtered.length}`:'0'} {search||status!=='all'?`matching students (${students.length} total)`:'students'}</span><p>Enrollment and credential updates are managed by the Registrar. This roster is read-only.</p></div>
   </section>
  </>}
 </div>;
}
