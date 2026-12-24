// The retired Evaluate Applications and Requirements URLs, through the real router, role gates and sign-in.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import App from '../App.jsx';
import { AuthProvider } from '../auth/AuthContext.jsx';
import { api, configureApiAuth } from '../api/client.js';
import { setAccessToken } from '../api.js';
import { activeNavPath, navGroupsFor, pages } from '../routes/routeConfig.js';

const tokenFor = role => `eyJhbGciOiJub25lIn0.${btoa(JSON.stringify({ roles: [role], exp: Math.floor(Date.now() / 1000) + 3600 })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')}.signature`;
let requests;

function serve(role) {
  const profile = { userId: 1, username: 'test', fullName: 'Test Staff', grants: [{ campusId: 1, campusCode: 'ILIGAN', role }] };
  api.defaults.adapter = async config => {
    requests.push(config.url);
    const url = config.url;
    const data = url === '/auth/login' ? { accessToken: tokenFor(role), user: profile }
      : url === '/auth/me' ? profile
      : url.startsWith('/notifications') ? { items: [], total: 0, unreadCount: 0 }
      : url.startsWith('/intake/reference-data') ? { campuses: [], terms: [], programs: [], vouchers: [] }
      : url.startsWith('/enrollment/applications') ? { items: [], total: 0 }
      : url.startsWith('/intake/applications/10') ? { id: 10, firstName: 'Ana', lastName: 'Santos', applicationNumber: 'APP-10', category: 'new', status: 'pre_enlisted', profile: {}, workflow: { application: { id: 10 }, checklist: { applicationId: 10, studentId: null, summary: { overallStatus: 'Pending', submitted: 0, mandatoryTotal: 1 }, items: [] } } }
      : url.startsWith('/applications/10/requirements/audit') ? { items: [], total: 0 }
      : {};
    return { status: 200, statusText: 'OK', headers: {}, config, data };
  };
}

function Where() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}
const where = () => screen.getByTestId('location').textContent;
async function show(path) {
  await act(async () => { render(<MemoryRouter initialEntries={[path]}><AuthProvider><App /><Where /></AuthProvider></MemoryRouter>); });
}
async function signedIn(role, path) {
  setAccessToken(tokenFor(role));
  serve(role);
  await show(path);
}

beforeEach(() => {
  requests = [];
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
});
afterEach(() => { cleanup(); setAccessToken(null); configureApiAuth(null, null); });

describe('retired applicant screens', () => {
  it('sends Evaluate Applications to the applicants who need review', async () => {
    await signedIn('ROLE_REGISTRAR', '/enrollment/evaluate');
    expect(where()).toBe('/enrollment/queue?status=submitted');
    expect(screen.getByRole('button', { name: /Needs review/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a notification link in the drawer on Requirements', async () => {
    await signedIn('ROLE_REGISTRAR', '/enrollment/requirements?applicationId=10');
    expect(where()).toBe('/enrollment/queue?applicationId=10&tab=requirements');
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    expect(within(drawer).getByRole('tab', { name: 'Requirements' })).toHaveAttribute('aria-selected', 'true');
  });

  it('maps the open-requirements link to the Documents filter, for an administrator too', async () => {
    await signedIn('ROLE_ADMIN', '/enrollment/requirements?requirements=open');
    expect(where()).toBe('/enrollment/queue?requirements=Open');
    expect(screen.getByLabelText('Documents')).toHaveValue('Open');
  });

  it('keeps the query string through sign-in', async () => {
    setAccessToken(null);
    serve('ROLE_REGISTRAR');
    await show('/enrollment/requirements?applicationId=10');
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'test' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'ChosenPassword123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('dialog', { name: 'Ana Santos' })).toBeInTheDocument();
    expect(where()).toBe('/enrollment/queue?applicationId=10&tab=requirements');
  });

  it.each([
    ['ROLE_ADMIN', '/enrollment/evaluate'], ['ROLE_TEACHER', '/enrollment/evaluate'], ['ROLE_TEACHER', '/enrollment/requirements'], ['ROLE_PRINCIPAL', '/enrollment/requirements'],
  ])('keeps the old role gate: %s may not open %s', async (role, path) => {
    await signedIn(role, path);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Access denied' })).toBeInTheDocument());
    // Named by the screen it now belongs to, not by the raw path.
    expect(screen.getByText('Applicants', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.queryByText(path)).not.toBeInTheDocument();
    expect(requests.some(url => url.startsWith('/enrollment/applications'))).toBe(false);
  });

  it.each(['registrar', 'admin'])('lists one Applicants entry for %s', role => {
    const items = navGroupsFor([role]).flatMap(group => group.items);
    expect(items.filter(item => item.path === '/enrollment/queue').map(item => item.label)).toEqual(['Applicants']);
    expect(items.some(item => ['Evaluate Applications', 'Requirements', 'Enrollment Queue'].includes(item.label))).toBe(false);
    expect(pages.some(page => ['/enrollment/evaluate', '/enrollment/requirements'].includes(page.path))).toBe(false);
    expect(activeNavPath('/enrollment/applicants/12')).toBe('/enrollment/queue');
  });

  it('keeps First-Week Attendance beside Applicants', () => {
    const groups = navGroupsFor(['registrar']);
    expect(groups.map(group => group.label)).not.toContain('Validation');
    expect(groups.find(group => group.label === 'Applications').items.map(item => item.label)).toEqual(['Applicants', 'Applicant Intake Form', 'Duplicate Records', 'First-Week Attendance']);
  });
});
