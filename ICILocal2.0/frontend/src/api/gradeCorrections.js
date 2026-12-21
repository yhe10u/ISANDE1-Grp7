import {apiRequest} from '../api.js';
import {api} from './client.js';

const base='/api/academic/grade-corrections';
const mark=(value,nonNumeric)=>value==null?(nonNumeric??null):Number(value);
const statusLabel=status=>status==='applied'?'Approved':status==='pending'?'Pending':status==='rejected'?'Rejected':status==='approved'?'Approved · not applied':status;
function summary(row){return {...row,requestNumber:`#${row.id}`,currentGrade:mark(row.value,row.mark),requestedGrade:Number(row.proposedValue),submittedAt:row.requestedAt,statusLabel:statusLabel(row.status)};}
export async function listGradeCorrections({status='pending',page=0,size=25}={}){
 const result=await apiRequest(`${base}?${new URLSearchParams({status,page:String(page),size:String(size)})}`);
 return {...result,items:result.items.map(summary)};
}
export async function gradeCorrectionCounts(){
 const statuses=['pending','applied','rejected','all'];
 const pages=await Promise.all(statuses.map(status=>apiRequest(`${base}?${new URLSearchParams({status,page:'0',size:'1'})}`)));
 const counts=Object.fromEntries(statuses.map((status,index)=>[status,pages[index].total]));
 return counts;
}
export async function getGradeCorrection(id){
 const row=await apiRequest(`${base}/${encodeURIComponent(id)}`),grade=row.grade;
 const history=[{id:'requested',status:'Requested',actor:row.requestedByName,occurredAt:row.requestedAt,reason:row.justification}];
 if(row.reviewedAt)history.push({id:'reviewed',status:statusLabel(row.status),actor:`Staff #${row.reviewedBy}`,occurredAt:row.reviewedAt,reason:row.reviewReason});
 return {...row,...grade,id:row.id,version:row.version,requestNumber:`#${row.id}`,currentGrade:mark(row.originalValue,row.originalMark),recordedGrade:mark(grade.value,grade.mark),requestedGrade:Number(row.proposedValue),reason:row.justification,submittedAt:row.requestedAt,requestedBy:row.requestedBy,requestedByName:row.requestedByName,statusLabel:statusLabel(row.status),history,evidence:row.evidence?[{...row.evidence,size:row.evidence.byteLength,name:row.evidence.filename}]:[]};
}
export function decideGradeCorrection(id,{decision,reason,version,gradeVersion}){
 return apiRequest(`${base}/${encodeURIComponent(id)}/review`,{method:'POST',body:JSON.stringify({decision,reason,version,gradeVersion})});
}
export async function downloadEvidence(caseId,file){
 try{
  const response=await api.get(`/academic/grade-corrections/${encodeURIComponent(caseId)}/evidence`,{responseType:'blob'});
  const blob=response.data instanceof Blob?response.data:new Blob([response.data]);
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=file?.filename||file?.name||'grade-correction-evidence';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),0);
 }catch(error){
  if(error.response?.data instanceof Blob){try{const body=JSON.parse(await error.response.data.text());throw new Error(body.detail||'Evidence could not be downloaded.');}catch(parsed){if(parsed instanceof SyntaxError)throw new Error('Evidence could not be downloaded.');throw parsed;}}
  throw error;
 }
}
