// Short-lived display snapshots only. Every visit still revalidates through the API.
// Never persist records to storage or use a snapshot to authorize a mutation.
const snapshots=new Map();
let generation=0;
const ttl=15000,maxEntries=20;
const eligible=path=>/^\/api\/(?:enrollment\/applications(?:\?|$)|intake\/statistics$)/.test(path||'');
export function snapshotGeneration(){return generation;}
export function clearSnapshots(){generation++;snapshots.clear();}
export function readSnapshot(path){
 const entry=snapshots.get(path);
 if(!entry)return null;
 if(entry.savedAt+ttl<=Date.now()){snapshots.delete(path);return null;}
 return entry;
}
export function rememberSnapshot(path,value,startedGeneration){
 if(!eligible(path)||startedGeneration!==generation)return;
 snapshots.delete(path);snapshots.set(path,{value,savedAt:Date.now()});
 while(snapshots.size>maxEntries)snapshots.delete(snapshots.keys().next().value);
}
