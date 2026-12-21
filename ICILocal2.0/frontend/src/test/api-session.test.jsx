import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {api,configureApiAuth} from '../api/client.js';
const originalAdapter=api.defaults.adapter;
let pending;
beforeEach(()=>{
 pending=[];configureApiAuth(null,null);
 api.defaults.adapter=config=>new Promise((resolve,reject)=>pending.push({config,resolve,reject}));
});
afterEach(()=>{configureApiAuth(null,null);api.defaults.adapter=originalAdapter;});
function fail(request,status=401){request.reject({config:request.config,response:{status,data:{}}});}
it('ignores an old account response after a new account signs in',async()=>{
 const oldExpired=vi.fn(),newExpired=vi.fn();configureApiAuth('old-test-token',oldExpired);
 const old=api.get('/auth/me').catch(error=>error);
 configureApiAuth('new-test-token',newExpired);
 expect(pending[0].config.headers.get('Authorization')).toBe('Bearer old-test-token');
 fail(pending[0]);await old;expect(oldExpired).not.toHaveBeenCalled();expect(newExpired).not.toHaveBeenCalled();
 const current=api.get('/auth/me').catch(error=>error);fail(pending[1]);await current;expect(newExpired).toHaveBeenCalledTimes(1);
});
it('treats same-token session reconfiguration as a new generation',async()=>{
 const expired=vi.fn();configureApiAuth('same-test-token',expired);const old=api.get('/students').catch(error=>error);
 configureApiAuth('same-test-token',expired);fail(pending[0]);await old;expect(expired).not.toHaveBeenCalled();
});
it('keeps current-session unauthorized handling active',async()=>{
 const expired=vi.fn();configureApiAuth('current-test-token',expired);const request=api.get('/students').catch(error=>error);
 fail(pending[0]);await request;expect(expired).toHaveBeenCalledTimes(1);
});
it('does not expire a session for login rejection or a forbidden response',async()=>{
 const expired=vi.fn();configureApiAuth('current-test-token',expired);
 const login=api.post('/auth/login',{}).catch(error=>error);fail(pending[0]);await login;
 const forbidden=api.get('/admin/accounts').catch(error=>error);fail(pending[1],403);await forbidden;expect(expired).not.toHaveBeenCalled();
});
it('ignores anonymous and signed-out requests after the session changes',async()=>{
 const expired=vi.fn();const anonymous=api.get('/auth/me').catch(error=>error);configureApiAuth('new-test-token',expired);
 fail(pending[0]);await anonymous;expect(expired).not.toHaveBeenCalled();
 const old=api.get('/students').catch(error=>error);configureApiAuth(null,expired);fail(pending[1]);await old;expect(expired).not.toHaveBeenCalled();
});
