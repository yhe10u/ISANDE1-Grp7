import {apiRequest} from '../api.js';
import {api} from './client.js';

// ICI2-27 registrar review of grade correction requests, backed by /api/academic/grade-corrections.
// The API reports an approved request as "applied"; the screen keeps the friendlier "approved" wording.
const base='/api/academic/grade-corrections';
const apiStatus={pending:'pending',approved:'applied',rejected:'rejected',all:'all'};
const uiStatus=status=>status==='applied'?'approved':status;
const number=value=>value==null?null:Number(value);
const requestNumber=id=>`GCR-${String(id).padStart(4,'0')}`;
// A grade is a number or a mark such as INC.
const gradeOf=(value,mark)=>value!=null?number(value):mark||null;

function summary(item){
 return {
  id:item.id,requestNumber:requestNumber(item.id),studentName:item.studentName,studentNumber:item.studentNumber,
  subject:item.subject,section:item.section,gradingPeriod:item.gradingPeriod,
  currentGrade:gradeOf(item.value,item.mark),requestedGrade:number(item.proposedValue),
  requestedBy:item.teacher,submittedAt:item.requestedAt,status:uiStatus(item.status),
 };
}

export async function listGradeCorrections({status,page}){
 const result=await apiRequest(`${base}?${new URLSearchParams({status:apiStatus[status]??'pending',page:String(page),size:'25'})}`);
 return {items:result.items.map(summary),total:result.total};
}

export async function getGradeCorrection(id){
 const data=await apiRequest(`${base}/${id}`);
 const grade=data.grade;
 const history=[{id:`requested-${data.id}`,status:'pending',actor:data.requestedByName,occurredAt:data.requestedAt,reason:'Request submitted'}];
 if(data.status!=='pending')history.push({id:`reviewed-${data.id}`,status:uiStatus(data.status),actor:data.reviewedByName,occurredAt:data.reviewedAt,reason:data.reviewReason});
 return {
  id:data.id,requestNumber:requestNumber(data.id),version:data.version,gradeVersion:grade.gradeVersion,
  studentName:grade.studentName,studentNumber:grade.studentNumber,subject:grade.subject,section:grade.section,gradingPeriod:grade.gradingPeriod,
  currentGrade:gradeOf(grade.value,grade.mark),requestedGrade:number(data.proposedValue),
  requestedBy:data.requestedByName,submittedAt:data.requestedAt,status:uiStatus(data.status),reason:data.justification,
  evidence:data.evidenceFilename?[{id:1,name:data.evidenceFilename,size:data.evidenceSize}]:[],history,
 };
}

export async function decideGradeCorrection(id,decision){
 if(!['approve','reject'].includes(decision.action))throw new Error('Choose approve or reject.');
 if(!decision.remarks?.trim())throw new Error('Remarks are required for the audit trail.');
 return apiRequest(`${base}/${id}/review`,{method:'POST',body:JSON.stringify({
  version:decision.version,gradeVersion:decision.gradeVersion,decision:decision.action,reason:decision.remarks.trim(),
 })});
}

function saveBlob(blob,name){
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
}
export async function downloadEvidence(caseId,file){
 const response=await api.get(`/academic/grade-corrections/${caseId}/evidence`,{responseType:'blob'});
 saveBlob(response.data,file.name);
}
