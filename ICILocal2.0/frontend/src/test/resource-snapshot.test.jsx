import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,render,screen,waitFor} from '@testing-library/react';
import {useResource} from '../EnrollmentWorkspace.jsx';
import {clearSnapshots,rememberSnapshot,snapshotGeneration} from '../readSnapshots.js';
import {apiRequest} from '../api.js';
vi.mock('../api.js',()=>({apiRequest:vi.fn()}));
const path='/api/enrollment/applications?page=0';let resolve,reject;
function Probe(){const value=useResource(path,{snapshot:true});return <><p>{value.data?.name??'No rows'}</p><span>{value.refreshing?'Refreshing':value.loading?'Loading':'Settled'}</span><p>{value.error}</p></>;}
beforeEach(()=>{clearSnapshots();apiRequest.mockReset();apiRequest.mockImplementation(()=>new Promise((yes,no)=>{resolve=yes;reject=no;}));rememberSnapshot(path,{name:'Recent results'},snapshotGeneration());});
afterEach(()=>cleanup());
it('renders a recent snapshot immediately and replaces it with a fresh server result',async()=>{
 render(<Probe/>);expect(screen.getByText('Recent results')).toBeVisible();expect(screen.getByText('Refreshing')).toBeVisible();
 expect(apiRequest).toHaveBeenCalledWith(path,expect.objectContaining({snapshot:true}));
 await act(async()=>resolve({name:'Fresh results'}));await screen.findByText('Fresh results');expect(screen.queryByText('Recent results')).not.toBeInTheDocument();
});
it('removes cached rows when revalidation denies access',async()=>{
 render(<Probe/>);await act(async()=>reject(Object.assign(new Error('Access denied'),{status:403})));
 await screen.findByText('Access denied');expect(screen.queryByText('Recent results')).not.toBeInTheDocument();
});
