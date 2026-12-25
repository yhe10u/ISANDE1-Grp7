import {useEffect,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router';
import {apiRequest} from './api.js';
import {readSnapshot} from './readSnapshots.js';
import './enrollment.css';
import {AttendanceTable,ConfirmEnrollmentDialog} from './enrollment/ConfirmEnrollment.jsx';
import PlacementWorkspace from './enrollment/Placement.jsx';

const request=(path,method,body,force=false,signal,snapshot=false)=>apiRequest(path,{method,force,signal,snapshot,body:body===undefined?undefined:JSON.stringify(body)});
export function useResource(path,{snapshot=false}={}){
  const initial=snapshot?readSnapshot(path):null;
  const [data,setData]=useState(initial?.value??null),[error,setError]=useState(''),[loading,setLoading]=useState(Boolean(path&&!initial)),[refreshing,setRefreshing]=useState(Boolean(initial)),[revision,setRevision]=useState(0);
  const previousPath=useRef(path);
  useEffect(()=>{
    let current=true;const controller=new AbortController();
    const cached=snapshot&&revision===0?readSnapshot(path):null;
    if(previousPath.current!==path){setData(cached?.value??null);previousPath.current=path;}
    else if(cached)setData(cached.value);
    setError('');
    if(!path){setLoading(false);setRefreshing(false);return;}
    setLoading(!cached);setRefreshing(Boolean(cached));
    request(path,undefined,undefined,revision>0,controller.signal,snapshot).then(value=>{if(current)setData(value);}).catch(e=>{if(current&&e.name!=='AbortError'){setError(e.message);if(e.status===401||e.status===403)setData(null);}}).finally(()=>{if(current){setLoading(false);setRefreshing(false);}});
    return()=>{current=false;controller.abort();};
  },[path,revision,snapshot]);
  const changed=previousPath.current!==path,cached=changed&&snapshot?readSnapshot(path):null;
  return {data:changed?(cached?.value??null):data,error:changed?'':error,loading:changed?Boolean(path&&!cached):loading,refreshing:changed?Boolean(cached):refreshing,reload:()=>setRevision(value=>value+1)};
}
export function useDebouncedValue(value,delay=300){
  const [settled,setSettled]=useState(value);
  useEffect(()=>{const timer=setTimeout(()=>setSettled(value),delay);return()=>clearTimeout(timer);},[value,delay]);
  return settled;
}
// Takes the text or the caught error itself: React cannot draw an Error, and the whole page would go blank.
export function Failure({error,reload}){return error?<div className="notice notice-error" role="alert">{error.message??error}{reload&&<button className="button button-outline retry-button" onClick={reload}>Reload records</button>}</div>:null;}
function Badge({children}){const value=String(children??'Pending');return <span className={`status ${['Complete','submitted','present','enrolled'].includes(value)?'status-success':['Incomplete','invalid','missing','absent'].includes(value)?'status-danger':'status-warning'}`}>{value.replaceAll('_',' ')}</span>;}
export function Pager({page,total,size=25,onChange,disabled=false}){return <div className="enrollment-pagination"><span>{total?`${page*size+1} to ${Math.min((page+1)*size,total)} of ${total}`:'No records'}</span><div className="table-actions"><button className="button button-outline" disabled={disabled||page===0} onClick={()=>onChange(page-1)}>Previous page</button><button className="button button-outline" disabled={disabled||(page+1)*size>=total} onClick={()=>onChange(page+1)}>Next page</button></div></div>;}
export function Confirm({title,children,busy,confirmDisabled=false,onCancel,onConfirm}){
  const ref=useRef(null);useEffect(()=>{const previous=document.activeElement;const dialog=ref.current;dialog.showModal();return()=>{dialog.close();previous?.focus();};},[]);
  return <dialog ref={ref} aria-labelledby="workflow-confirm-title" onCancel={e=>{e.preventDefault();if(!busy)onCancel();}}><h2 id="workflow-confirm-title">{title}</h2>{children}<div className="component-row"><button className="button button-outline" disabled={busy} onClick={onCancel}>Cancel</button><button className="button" disabled={busy||confirmDisabled} onClick={onConfirm}>{busy?'Saving…':'Confirm'}</button></div></dialog>;
}
const emptyFilters={search:'',campusId:'',termId:'',programId:'',requirementsStatus:'',district:'',transportRoute:''};
function query(filters,page,status=''){const p=new URLSearchParams({page:String(page),size:'25'});for(const [key,value] of Object.entries({...filters,status}))if(value)p.set(key,value);return p.toString();}
function Filters({reference,onApply,mode}){
  const [filters,setFilters]=useState(emptyFilters);
  const change=key=>e=>setFilters({...filters,[key]:e.target.value});
  return <form className="enrollment-filters" onSubmit={e=>{e.preventDefault();onApply(filters);}}>
    {mode!=='sections'&&<div className="filter-search"><label htmlFor="app-search">Find an application</label><input id="app-search" placeholder="Name, application number, LRN…" value={filters.search} maxLength={200} onChange={change('search')}/></div>}
    {[['campusId','Campus','campuses'],['termId','Term','terms'],['programId','Program','programs']].map(([key,label,source])=><div key={key}><label htmlFor={`filter-${key}`}>{label}</label><select id={`filter-${key}`} value={filters[key]} onChange={change(key)}><option value="">All {label==='Campus'?'campuses':`${label.toLowerCase()}s`}</option>{reference?.[source]?.map(r=><option key={r.id} value={r.id}>{r.academicYear?`${r.academicYear} / `:''}{r.name}</option>)}</select></div>)}
    {mode==='requirements'&&<div><label htmlFor="completeness">Document completeness</label><select id="completeness" value={filters.requirementsStatus} onChange={change('requirementsStatus')}><option value="">All statuses</option>{['Complete','Incomplete','Pending'].map(s=><option key={s}>{s}</option>)}</select></div>}
    {mode==='allocation'&&['district','transportRoute'].map(key=><div key={key}><label htmlFor={`filter-${key}`}>{key==='district'?'Residential district':'Transportation route'}</label><input id={`filter-${key}`} maxLength={200} value={filters[key]} onChange={change(key)}/></div>)}
    <button className="button" type="submit">Apply filters</button>
  </form>;
}
function Directory({resource,page,setPage,selected,onSelect,mode}){
  const rows=resource.data?.items??[];
  return <section className="panel"><h2>{mode==='allocation'?'Confirmed enrollments':'Applications'}</h2><div className="panel-body">
    <Failure error={resource.error} reload={resource.reload}/>{resource.loading&&<p role="status">Loading applications…</p>}
    {!resource.loading&&!resource.error&&(rows.length?<div className="setup-table-wrap"><table className="setup-table"><thead><tr><th>Applicant</th><th>Campus / program</th><th>Documents</th><th>{mode==='allocation'?'Section':'Standing'}</th><th>Action</th></tr></thead><tbody>{rows.map(row=><tr key={row.id} className={String(row.id)===selected?'selected-row':''}><td><strong>{row.name}</strong><small>{row.applicationNumber}</small></td><td>{row.campus}<small>{row.program} / {row.gradeLevel||'Grade not recorded'}</small>{mode==='allocation'&&<small>{row.district||'District not recorded'} / {row.transportRoute||'Route not recorded'}</small>}</td><td><Badge>{row.requirementsStatus}</Badge></td><td>{mode==='allocation'?row.section||'Unassigned':<Badge>{row.status}</Badge>}</td><td><button className="button button-outline" onClick={()=>onSelect(String(row.id))} aria-label={`Open ${row.applicationNumber}`}>Open</button></td></tr>)}</tbody></table></div>:<div className="empty-state"><h3>No applications found</h3><p>Try another filter. Applications must be supplied by the enrollment intake workflow.</p></div>)}
    <Pager page={page} total={resource.data?.total??0} onChange={setPage} disabled={resource.loading}/>
  </div></section>;
}
function DocumentEditor({item,applicationId,onSaved}){
  const [status,setStatus]=useState(item.status),[notes,setNotes]=useState(item.notes??''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function save(e){e.preventDefault();setBusy(true);setError('');try{await request(`/api/applications/${applicationId}/requirements/${encodeURIComponent(item.code)}`,'PUT',{status,notes,version:item.version});onSaved('Document verification saved.');}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <form className="document-editor" onSubmit={save}><div><h3>{item.name}</h3><span className="field-help">{item.mandatory?'Mandatory credential':'Optional credential'} / <Badge>{item.status}</Badge></span>{item.verifiedAt&&<p className="field-help">Verified {new Date(item.verifiedAt).toLocaleString()} / Staff #{item.verifiedBy}</p>}</div><div><label htmlFor={`document-${item.code}`}>Status: {item.code}</label><select id={`document-${item.code}`} value={status} disabled={busy} onChange={e=>setStatus(e.target.value)}>{['submitted','missing','pending','invalid'].map(s=><option key={s} value={s}>{s[0].toUpperCase()+s.slice(1)}</option>)}</select><label htmlFor={`notes-${item.code}`}>Verification notes: {item.code}</label><textarea id={`notes-${item.code}`} maxLength={2000} value={notes} disabled={busy} onChange={e=>setNotes(e.target.value)}/><Failure error={error}/><button className="button button-outline" disabled={busy}>{busy?'Saving…':`Save ${item.code}`}</button></div></form>;
}
export function History({id,revision}){
  const [page,setPage]=useState(0);const history=useResource(`/api/applications/${id}/requirements/audit?page=${page}&size=25&revision=${revision}`);
  return <section className="panel"><h2>Verification history</h2><div className="panel-body"><Failure error={history.error} reload={history.reload}/>{history.loading&&<p role="status">Loading verification history…</p>}{history.data?.items?.length?<ol className="verification-history">{history.data.items.map(event=><li key={event.id}><strong>{event.requirementCode}</strong> / {event.oldStatus??'Unrecorded'} → {event.newStatus??'Removed'}<small>{event.actorName??'System / historical record'} / {new Date(event.occurredAt).toLocaleString()}</small>{event.oldNotes&&<p>Previous notes: {event.oldNotes}</p>}{event.newNotes&&<p>{event.newNotes}</p>}</li>)}</ol>:!history.loading&&!history.error&&<p>No verification changes recorded.</p>}<Pager page={page} total={history.data?.total??0} onChange={setPage}/></div></section>;
}
function ContactDetails({detail,onClose}){
  const ref=useRef(null),student=useResource(detail.checklist.studentId?`/api/students/${detail.checklist.studentId}`:null);
  useEffect(()=>{const previous=document.activeElement,dialog=ref.current;dialog.showModal();return()=>{dialog.close();previous?.focus();};},[]);
  return <dialog ref={ref} aria-labelledby="contact-title" onCancel={event=>{event.preventDefault();onClose();}}><h2 id="contact-title">Contact details for follow-up</h2><h3>{detail.application.name}</h3><p>Phone: {detail.application.phone||student.data?.phone||'Not recorded'}</p><p>Email: {detail.application.email||student.data?.email||'Not recorded'}</p><h3>Parent / guardian contacts</h3><Failure error={student.error} reload={student.reload}/>{student.loading&&<p role="status">Loading guardian contacts…</p>}{student.data?.guardians?.map((guardian,index)=><p key={index}><strong>{guardian.full_name}</strong> / {guardian.relationship}<br/>{guardian.phone||'Phone not recorded'}</p>)}{!detail.checklist.studentId&&detail.application.guardians?.map((guardian,index)=><p key={index}><strong>{guardian.fullName}</strong> / {guardian.relationship}<br/>{guardian.phone||'Phone not recorded'}</p>)}{!student.loading&&!student.error&&!student.data?.guardians?.length&&!detail.application.guardians?.length&&<p>No guardian contact recorded.</p>}<p className="field-help">Use these details to contact the applicant or guardian. This screen does not send a message.</p><button className="button" onClick={onClose}>Close contact details</button></dialog>;
}
export function Requirements({detail,onSaved,revision}){
  const checklist=detail.checklist;
  const [contactOpen,setContactOpen]=useState(false);
  return <><button className="button button-outline" onClick={()=>setContactOpen(true)}>Contact details for follow-up</button>{contactOpen&&<ContactDetails detail={detail} onClose={()=>setContactOpen(false)}/>}<div className="enrollment-stats"><div><span>Overall completeness</span><Badge>{checklist.summary.overallStatus}</Badge></div><div><span>Mandatory submitted</span><strong>{checklist.summary.submitted} / {checklist.summary.mandatoryTotal}</strong></div><div><span>Needs attention</span><strong>{checklist.summary.missing+checklist.summary.invalid}</strong></div></div><section className="panel"><h2>Credential checklist</h2><div className="panel-body"><p className="field-help">Verify the document before marking it Submitted. Optional documents do not block mandatory completeness.</p>{checklist.items.map(item=><DocumentEditor key={`${item.code}-${item.version}`} item={item} applicationId={checklist.applicationId} onSaved={onSaved}/>)}</div></section><History key={checklist.applicationId} id={checklist.applicationId} revision={revision}/></>;
}
function AttendanceDates({detail,onSaved}){
  const window=detail.attendanceWindow??{configured:false,version:0};
  const [start,setStart]=useState(window.startsOn??''),[end,setEnd]=useState(window.endsOn??''),[note,setNote]=useState(window.approvalNote??''),[orientationStart,setOrientationStart]=useState(window.orientationStartsOn??''),[orientationEnd,setOrientationEnd]=useState(window.orientationEndsOn??''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function save(event){event.preventDefault();setBusy(true);setError('');try{await request(`/api/enrollment/attendance-window?campusId=${detail.application.campusId}&termId=${detail.application.termId}`,'PUT',{startsOn:start,endsOn:end,approvalNote:note,version:window.version,orientationStartsOn:orientationStart||null,orientationEndsOn:orientationEnd||null});onSaved('Approved attendance dates saved.');}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <details className="panel"><summary style={{padding:16,cursor:'pointer'}}>Approved orientation / first-week dates: {window.configured?`${window.startsOn} to ${window.endsOn}`:'not configured'}</summary><form className="panel-body" onSubmit={save}><p>In-system attendance is for first-week enrollment confirmation to prevent ghost students and invalid voucher claims. Enter institution-approved dates for this campus and term. Orientation is usually about two weeks before classes, and first-week class attendance is usually in August's first week. Campus schedules can differ. No exact dates are guessed. When unconfigured, only the Present-attendance gate is enforced; a specific school calendar has not been certified.</p><Failure error={error}/><label htmlFor="orientation-start">Approved attendance start (first week)</label><input id="orientation-start" type="date" required value={start} disabled={busy} onChange={event=>setStart(event.target.value)}/><label htmlFor="orientation-end">Approved attendance end (first week)</label><input id="orientation-end" type="date" required min={start} value={end} disabled={busy} onChange={event=>setEnd(event.target.value)}/><label htmlFor="orientation-event-start">Orientation event start (optional)</label><input id="orientation-event-start" type="date" value={orientationStart} disabled={busy} onChange={event=>setOrientationStart(event.target.value)}/><label htmlFor="orientation-event-end">Orientation event end (optional)</label><input id="orientation-event-end" type="date" min={orientationStart} value={orientationEnd} disabled={busy} onChange={event=>setOrientationEnd(event.target.value)}/><label htmlFor="orientation-note">Approval reference / reason</label><textarea id="orientation-note" required maxLength={2000} value={note} disabled={busy} onChange={event=>setNote(event.target.value)}/><button className="button" disabled={busy}>Save approved attendance dates</button></form></details>;
}
function Attendance({detail,onSaved,onConfirm}){
  const today=new Date().toLocaleDateString('en-CA');
  const [date,setDate]=useState(today),[status,setStatus]=useState('pending'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const recorded=detail.attendance.find(row=>row.date===date);
  useEffect(()=>{setStatus(recorded?.status??'pending');},[date,recorded?.status]);
  async function save(e){e.preventDefault();setBusy(true);setError('');try{await request(`/api/applications/${detail.application.id}/attendance/${date}`,'PUT',{status,version:recorded?.version??0});onSaved('Attendance recorded.');}catch(e){setError(e.message);}finally{setBusy(false);}}
  return <><AttendanceDates key={`${detail.application.id}-${detail.attendanceWindow?.version??0}`} detail={detail} onSaved={onSaved}/><Failure error={error}/><div className="two-columns"><section className="panel"><h2>First-week / orientation attendance</h2><form className="panel-body" onSubmit={save}><label htmlFor="attendance-date">Attendance date</label><input id="attendance-date" type="date" required max={today} value={date} disabled={busy} onChange={e=>setDate(e.target.value)}/><label htmlFor="attendance-status">Attendance status</label><select id="attendance-status" value={status} disabled={busy} onChange={e=>setStatus(e.target.value)}>{['pending','present','absent','excused'].map(s=><option key={s}>{s}</option>)}</select><button className="button" disabled={busy||!date}>{busy?'Saving…':'Save attendance'}</button><ul className="verification-history">{detail.attendance.map(row=><li key={row.date}>{row.date} / <Badge>{row.status}</Badge><small>Recorded by staff #{row.recordedBy??'Not recorded'}</small></li>)}</ul></form></section><section className="panel"><h2>Enrollment confirmation</h2><div className="panel-body"><p>Documents: <Badge>{detail.checklist.summary.overallStatus}</Badge></p><p>Present attendance: <strong>{detail.attendancePresent?'Verified':'Not verified'}</strong></p>{detail.enrollment?.status==='enrolled'?<div className="notice"><strong>Enrollment confirmed</strong><p>{new Date(detail.enrollment.confirmedAt).toLocaleString()}</p><Link to={`/enrollment/enrolled?applicationId=${detail.application.id}`}>Continue to section allocation →</Link></div>:<><ul className="confirmation-blockers">{detail.blockers.map(b=><li key={b}>{b}</li>)}</ul><button className="button" disabled={busy||!detail.canConfirm} onClick={onConfirm}>Confirm enrollment</button></>}</div></section></div></>;
}
function SectionCard({section,children}){return <article className="section-card"><div className="section-card-heading"><h3>{section.name}</h3><Badge>{section.available>0?'Available':'Full'}</Badge></div><p>{section.program} / Grade {String(section.gradeLevel).replace(/^Grade\s+/i,'')} / {section.room||'Room not set'}</p><p className="field-help">{section.campus}<br/>{section.term}<br/>{section.adviser||'Adviser not assigned'}</p><progress aria-label={`${section.name} occupied seats`} max={section.capacity} value={section.occupied}/><p><strong>{section.occupied} / {section.capacity}</strong> seats occupied / {section.available} available</p>{children}</article>;}
const headings={requirements:'Requirements',attendance:'First-Week Attendance',allocation:'Enrolled & Assigned'};
/** Enrolled & Assigned has its own two-pane screen (ICI2-100); requirements and attendance share the workspace below. */
export default function EnrollmentWorkspace({mode}){return mode==='allocation'?<PlacementWorkspace/>:<ApplicationWorkspace mode={mode}/>;}
function ApplicationWorkspace({mode}){
  const [params,setParams]=useSearchParams(),[filters,setFilters]=useState(emptyFilters),[page,setPage]=useState(0),[notice,setNotice]=useState(''),[revision,setRevision]=useState(0);
  const selected=params.get('applicationId')??'';
  const reference=useResource('/api/enrollment/reference-data');
  const directory=useResource(`/api/enrollment/applications?${query(filters,page,mode==='allocation'?'enrolled':'')}`);
  const detail=useResource(/^\d+$/.test(selected)?`/api/applications/${selected}/enrollment`:null);
  const selectedRow=directory.data?.items.find(row=>String(row.id)===selected);
  function saved(message){setNotice(message);setRevision(r=>r+1);detail.reload();directory.reload();}
  // ICI2-99: the confirm dialog opens from a row or the confirmation panel. When it closes and its trigger is gone
  // (the row's next step changed), focus that row's action instead of losing it.
  const [confirmingId,setConfirmingId]=useState(null),[focusAttendance,setFocusAttendance]=useState(false);
  const lastConfirm=useRef(null),[returnFocus,setReturnFocus]=useState(null);
  useEffect(()=>{
    if(confirmingId){lastConfirm.current=confirmingId;return;}
    if(lastConfirm.current){setReturnFocus(lastConfirm.current);lastConfirm.current=null;}
  },[confirmingId]);
  // Wait for the list to finish reloading: a confirmed row swaps its button for a link.
  useEffect(()=>{
    if(!returnFocus||directory.loading)return;
    if(!document.activeElement||document.activeElement===document.body)document.querySelector(`[data-row-action="${returnFocus}"]`)?.focus();
    setReturnFocus(null);
  },[returnFocus,directory.loading,directory.data]);
  useEffect(()=>{
    if(!focusAttendance||!detail.data||String(detail.data.application.id)!==selected)return;
    const input=document.getElementById('attendance-date');input?.scrollIntoView?.({block:'center'});input?.focus();setFocusAttendance(false);
  },[focusAttendance,detail.data,selected]);
  const confirmDetail=confirmingId&&detail.data&&String(detail.data.application.id)===confirmingId?detail.data:null;
  const programName=id=>reference.data?.programs?.find(item=>String(item.id)===String(id))?.name;
  const termName=id=>{const term=reference.data?.terms?.find(item=>String(item.id)===String(id));return term?`${term.academicYear} / ${term.name}`:undefined;};
  const open=(id,extra)=>{setParams({applicationId:String(id)});setNotice('');extra?.();};
  return <><div className="page-heading"><p className="eyebrow">Enrollment management</p><h1>{headings[mode]}</h1><p>{mode==='requirements'?'Verify credentials and keep an attributed history of every change.':mode==='attendance'?'Verify attendance and confirm eligible pre-enlisted students.':'Allocate confirmed students using current section capacity.'}</p></div><Failure error={reference.error} reload={reference.reload}/>{notice&&<p className="notice" role="status">{notice}</p>}<Filters reference={reference.data} mode={mode} onApply={f=>{setFilters(f);setPage(0);}}/>{mode==='attendance'
      ?<section className="panel" aria-labelledby="attendance-applicants-title"><h2 id="attendance-applicants-title">Applicants</h2><div className="panel-body">
        <Failure error={directory.error} reload={directory.reload}/>{directory.loading&&!directory.data&&<p role="status">Loading applications…</p>}
        {directory.data&&(directory.data.items.length
          ?<AttendanceTable rows={directory.data.items} selected={selected} onRecord={row=>open(row.id,()=>setFocusAttendance(true))} onConfirm={row=>open(row.id,()=>setConfirmingId(String(row.id)))}/>
          :<div className="empty-state"><h3>No applications found</h3><p>Try another filter.</p></div>)}
        <Pager page={page} total={directory.data?.total??0} onChange={setPage} disabled={directory.loading}/>
      </div></section>
      :<Directory resource={directory} page={page} setPage={setPage} selected={selected} mode={mode} onSelect={id=>{setParams({applicationId:id});setNotice('');}}/>}
    <Failure error={detail.error} reload={detail.reload}/>{detail.loading&&<p role="status">Loading application…</p>}{!selected&&<p className="notice">Open an application above to begin.</p>}{detail.data&&<section aria-label="Selected application"><div className="selected-app"><div><p className="eyebrow">{detail.data.application.applicationNumber}</p><h2>{detail.data.application.name}</h2></div><div className="component-row"><Link className="button button-outline" to={`/enrollment/queue?applicationId=${selected}&tab=requirements`}>Documents</Link><Link className="button button-outline" to={`/enrollment/attendance?applicationId=${selected}`}>Attendance</Link><button className="button button-outline" onClick={()=>{detail.reload();directory.reload();}}>Reload application</button></div></div>{mode==='requirements'?<Requirements detail={detail.data} onSaved={saved} revision={revision}/>:mode==='attendance'?<Attendance key={selected} detail={detail.data} onSaved={saved} onConfirm={()=>setConfirmingId(selected)}/>:null}</section>}
    {confirmDetail&&<ConfirmEnrollmentDialog detail={confirmDetail} programName={programName(confirmDetail.application.programId)??selectedRow?.program} termName={termName(confirmDetail.application.termId)??selectedRow?.term}
      onClose={()=>setConfirmingId(null)} onRefused={()=>{detail.reload();directory.reload();}}
      onConfirmed={app=>{setConfirmingId(null);saved(`${app.name} is enrolled. Place them in a section from Enrolled & Assigned.`);}}/>}</>;
}
const emptySection={campusId:'',termId:'',programId:'',name:'',gradeLevel:'',room:'',capacity:'40',adviserId:''};
export function SectionConfiguration(){
  const reference=useResource('/api/enrollment/reference-data');
  const [filters,setFilters]=useState({}),[page,setPage]=useState(0),[form,setForm]=useState(emptySection),[editing,setEditing]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[deleting,setDeleting]=useState(null);
  const rows=useResource(`/api/sections?${query(filters,page)}`);
  const first=useRef(null);
  function reset(){setForm(emptySection);setEditing(null);}
  async function save(e){e.preventDefault();setBusy(true);setError('');setNotice('');try{const payload={...form,campusId:Number(form.campusId),termId:Number(form.termId),programId:Number(form.programId),capacity:Number(form.capacity),adviserId:form.adviserId?Number(form.adviserId):null,...(editing?{version:editing.version}:{})};await request(`/api/sections${editing?`/${editing.id}`:''}`,editing?'PUT':'POST',payload);setNotice(editing?'Section updated.':'Section created.');reset();rows.reload();}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function remove(){setBusy(true);setError('');try{await request(`/api/sections/${deleting.id}?version=${deleting.version}`,'DELETE');setDeleting(null);if(editing?.id===deleting.id)reset();rows.reload();setNotice('Section deleted.');}catch(e){setDeleting(null);setError(e.message);}finally{setBusy(false);}}
  return <><div className="page-heading"><p className="eyebrow">Enrollment management</p><h1>Section Configuration</h1><p>Configure sections and classroom capacity for each campus, term and program.</p></div><Failure error={reference.error} reload={reference.reload}/><Failure error={error}/>{notice&&<p className="notice" role="status">{notice}</p>}
    <div className="setup-layout"><section className="panel"><h2>{editing?'Edit section':'Create section'}</h2><form className="panel-body" onSubmit={save}>
      {[['campusId','Campus','campuses'],['termId','Academic term','terms'],['programId','Program / strand','programs']].map(([key,label,source],index)=><div key={key}><label htmlFor={`section-${key}`}>{label}</label><select ref={index===0?first:undefined} id={`section-${key}`} required disabled={busy||Boolean(editing)} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value,...(key==='campusId'?{adviserId:''}:{})})}><option value="">Select {label.toLowerCase()}…</option>{reference.data?.[source]?.map(r=><option key={r.id} value={r.id}>{r.academicYear?`${r.academicYear} / `:''}{r.name}</option>)}</select></div>)}
      {[['name','Section name','text',200],['gradeLevel','Grade level','text',30],['room','Room','text',200],['capacity','Maximum seats','number']].map(([key,label,type,max])=><div key={key}><label htmlFor={`section-${key}`}>{label}</label><input id={`section-${key}`} required={key!=='room'} type={type} min={type==='number'?1:undefined} max={type==='number'?10000:undefined} maxLength={max} value={form[key]} disabled={busy} onChange={e=>setForm({...form,[key]:e.target.value})}/></div>)}
      <label htmlFor="section-adviser">Adviser</label><select id="section-adviser" value={form.adviserId} disabled={busy} onChange={e=>setForm({...form,adviserId:e.target.value})}><option value="">Not assigned</option>{reference.data?.advisers?.filter(a=>String(a.campusId)===String(form.campusId)).map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>{editing&&<p className="field-help">Campus, term and program are fixed. Referenced sections retain their grade level and cannot be deleted.</p>}<div className="component-row"><button className="button" disabled={busy||reference.loading}>{busy?'Saving…':editing?'Save section':'Create section'}</button>{editing&&<button type="button" className="button button-outline" disabled={busy} onClick={reset}>Cancel edit</button>}</div>
    </form></section><section className="panel"><h2>Section capacity</h2><div className="panel-body"><Filters reference={reference.data} mode="sections" onApply={f=>{setFilters({campusId:f.campusId,termId:f.termId,programId:f.programId});setPage(0);}}/><Failure error={rows.error} reload={rows.reload}/>{rows.loading&&<p role="status">Loading sections…</p>}<div className="section-grid">{rows.data?.items.map(row=><SectionCard key={row.id} section={row}><div className="table-actions"><button className="button button-outline" disabled={busy} onClick={()=>{setEditing(row);setError('');setForm(Object.fromEntries(Object.keys(emptySection).map(k=>[k,row[k]==null?'':String(row[k])])));first.current?.focus();}}>Edit {row.name}</button><button className="button button-outline delete-action" disabled={busy} onClick={()=>setDeleting(row)}>Delete {row.name}</button></div></SectionCard>)}</div>{rows.data?.items.length===0&&<p>No sections configured. Add the first section using the form.</p>}<Pager page={page} total={rows.data?.total??0} onChange={setPage}/></div></section></div>{deleting&&<Confirm title="Delete section?" busy={busy} onCancel={()=>setDeleting(null)} onConfirm={remove}><p>Delete {deleting.name}? Sections referenced by enrollments or classes will be preserved.</p></Confirm>}</>;
}
