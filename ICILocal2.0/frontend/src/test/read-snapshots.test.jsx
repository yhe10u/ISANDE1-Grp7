import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {clearSnapshots,readSnapshot,rememberSnapshot,snapshotGeneration} from '../readSnapshots.js';
beforeEach(()=>clearSnapshots());afterEach(()=>vi.useRealTimers());
const path='/api/enrollment/applications?page=0';
it('keeps only short-lived queue and statistics display snapshots',()=>{
 vi.useFakeTimers();rememberSnapshot(path,{items:[1]},snapshotGeneration());expect(readSnapshot(path).value.items).toEqual([1]);
 for(const sensitive of ['/api/auth/me','/api/admin/accounts','/api/sections','/api/intake/applications/1','/api/applications/1/enrollment']){rememberSnapshot(sensitive,{secret:true},snapshotGeneration());expect(readSnapshot(sensitive)).toBeNull();}
 vi.advanceTimersByTime(15000);expect(readSnapshot(path)).toBeNull();
});
it('cannot restore a snapshot from before invalidation',()=>{
 const old=snapshotGeneration();clearSnapshots();rememberSnapshot(path,{items:['old']},old);expect(readSnapshot(path)).toBeNull();
});
it('bounds retained search pages',()=>{
 for(let i=0;i<21;i++)rememberSnapshot(`/api/enrollment/applications?page=${i}`,{},snapshotGeneration());
 expect(readSnapshot(path)).toBeNull();expect(readSnapshot('/api/enrollment/applications?page=20')).not.toBeNull();
});
