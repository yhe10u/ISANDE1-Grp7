import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { apiRequest } from '../api.js';
import ApplicantsScreen from '../enrollment/ApplicantsScreen.jsx';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));
vi.mock('../api/download.js', () => ({ downloadFile: vi.fn() }));

const item = (code, name, status) => ({ code, name, mandatory: true, status, version: 0, notes: null });
const waiting = extra => ({ id: 7, status: 'open', version: 2, message: 'Fix the birth date.', details: ['identity'], requirementCodes: ['PSA'], requestedBy: 'Rita Registrar',
  requestedAt: '2026-12-20T01:00:00Z', expiresAt: '2026-12-30T01:00:00Z', submittedAt: null, submittedBy: null, changes: [], documents: [], ...extra });
let detail, corrections, posts, refuse;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  corrections = []; posts = []; refuse = '';
  detail = { id: 10, version: 3, applicationNumber: 'APP-10', firstName: 'Ana', lastName: 'Santos', category: 'new', status: 'submitted', workflow: { application: { id: 10 }, checklist: {
    applicationId: 10, studentId: null, summary: { overallStatus: 'Pending', submitted: 1, mandatoryTotal: 3 },
    items: [item('PSA', 'Birth Certificate', 'invalid'), item('FORM137', 'Report Card', 'pending'), item('GOOD_MORAL', 'Good Moral', 'verified')] } } };
  apiRequest.mockImplementation(async (path, options = {}) => {
    if (options.method === 'POST') {
      if (refuse) throw new Error(refuse);
      posts.push([path, JSON.parse(options.body)]);
      if (path.endsWith('/cancel')) { corrections = [waiting({ status: 'cancelled' })]; return { items: corrections }; }
      corrections = [waiting()];
      return { id: 7, code: 'ABCD-EFGH-JKLM', applicationNumber: 'APP-10', expiresAt: '2026-12-30T01:00:00Z' };
    }
    if (path === '/api/applications/10/corrections') return { items: corrections };
    if (path.endsWith('/reference-data')) return { campuses: [], terms: [], programs: [] };
    if (path.startsWith('/api/enrollment/applications?')) return { items: [{ id: 10, firstName: 'Ana', lastName: 'Santos', status: 'submitted', correction: corrections[0]?.status === 'submitted' ? 'corrected' : corrections[0] ? 'waiting' : null }], total: 1 };
    if (path === '/api/intake/applications/10') return structuredClone(detail);
    if (path.includes('/requirements/audit')) return { items: [], total: 0 };
    throw new Error(`Unexpected ${path}`);
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const show = (tab = 'corrections') => render(<MemoryRouter initialEntries={[`/enrollment/queue?applicationId=10&tab=${tab}`]}><ApplicantsScreen /></MemoryRouter>);

describe('Corrections tab', () => {
  it('asks for the ticked details and documents and shows the code once, also after a look at another tab', async () => {
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    show();
    expect(await screen.findByLabelText(/Birth Certificate/)).toBeChecked();
    expect(screen.getByLabelText(/Report Card/)).not.toBeChecked();
    expect(screen.queryByLabelText(/Good Moral/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create code' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Name, birth date, sex and LRN'));
    fireEvent.change(screen.getByLabelText('What should be corrected?'), { target: { value: ' Fix the birth date. ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));

    expect(await screen.findByText('ABCD-EFGH-JKLM')).toBeInTheDocument();
    expect(posts).toEqual([['/api/applications/10/corrections', { details: ['identity'], requirementCodes: ['PSA'], message: 'Fix the birth date.', version: 3 }]]);
    expect(screen.getByRole('heading', { name: 'Give this code to the applicant' })).toHaveFocus();
    expect(screen.getByText(/make sure you are speaking with the applicant/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    await screen.findByText(/^Copied/);
    const text = writeText.mock.calls[0][0];
    expect(text).toContain('Fix the birth date.');
    expect(text).toContain(`${window.location.origin}/apply/correct#number=APP-10&code=ABCD-EFGH-JKLM`);
    expect(text).toContain('Code: ABCD-EFGH-JKLM');
    expect(text).toContain('It stops working after you send the correction.');
    expect(screen.getByText(/It stops working after the correction is sent/)).toBeInTheDocument();
    expect(document.body.textContent + text).not.toMatch(/works once|code once/);

    fireEvent.click(screen.getByRole('tab', { name: 'Summary' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Corrections' }));
    expect(screen.getByText('ABCD-EFGH-JKLM')).toBeInTheDocument();
    expect(await screen.findByText('Waiting for applicant')).toBeInTheDocument();
  });

  it('does not show the code of an open correction again, but makes a new one or cancels', async () => {
    corrections = [waiting()];
    show();
    expect(await screen.findByText(/Waiting for the applicant until/)).toBeInTheDocument();
    expect(screen.queryByText('ABCD-EFGH-JKLM')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create code' })).not.toBeInTheDocument();
    expect(screen.getByText('Asked for: Name, birth date, sex and LRN; Birth Certificate')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make a new code' }));
    expect(await screen.findByText('ABCD-EFGH-JKLM')).toBeInTheDocument();
    expect(posts[0][1]).toEqual({ details: ['identity'], requirementCodes: ['PSA'], message: 'Fix the birth date.', version: 3 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel correction' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }));
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(posts[1]).toEqual(['/api/applications/10/corrections/7/cancel', { version: 2 }]);
    expect(screen.queryByText('ABCD-EFGH-JKLM')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create code' })).toBeInTheDocument();
  });

  it('shows what changed, before and after', async () => {
    corrections = [waiting({ status: 'submitted', submittedAt: '2026-12-21T01:00:00Z', changes: [{ field: 'Birth date', before: '2009-01-01', after: '2010-01-01' }, { field: 'Middle name', before: null, after: 'Cruz' }],
      documents: [{ name: 'Report Card', beforeFile: null, afterFile: 'card.pdf', beforeStatus: null, afterStatus: 'pending', newFile: true },
        { name: 'Good Moral', beforeFile: 'moral.pdf', afterFile: 'moral.pdf', beforeStatus: 'verified', afterStatus: 'pending', newFile: false }] })];
    show();
    const changed = await screen.findByRole('table', { name: 'Changed details' });
    expect(within(changed).getByRole('row', { name: 'Birth date 2009-01-01 2010-01-01' })).toBeInTheDocument();
    expect(within(changed).getByRole('row', { name: 'Middle name Blank Cruz' })).toBeInTheDocument();
    const checked = screen.getByRole('table', { name: 'Documents to check' });
    expect(within(checked).getByRole('row', { name: 'Report Card Not given before New file: card.pdf' })).toBeInTheDocument();
    expect(within(checked).getByRole('row', { name: 'Good Moral Verified Check again, because the details changed' })).toBeInTheDocument();
    expect(screen.getAllByText('Corrected by applicant')).toHaveLength(2);
  });

  it('shows what was asked for but not sent', async () => {
    corrections = [waiting({ status: 'submitted', submittedAt: '2026-12-21T01:00:00Z', details: ['contact'], requirementCodes: ['PSA', 'FORM137'],
      documents: [{ code: 'FORM137', name: 'Report Card', beforeFile: null, afterFile: 'card.pdf', beforeStatus: null, afterStatus: 'pending', newFile: true },
        { code: 'PSA', name: 'Birth Certificate', beforeFile: 'psa.pdf', afterFile: 'psa.pdf', beforeStatus: 'verified', afterStatus: 'pending', newFile: false }] })];
    show();
    expect(await screen.findByText('Asked for: Phone and email; Birth Certificate; Report Card')).toBeInTheDocument();
    expect(screen.getByText('Not sent: Birth Certificate')).toBeInTheDocument();
    expect(screen.getByText('No details were changed.')).toBeInTheDocument();
  });

  it('no longer asks for a document that was accepted in the meantime', async () => {
    corrections = [waiting({ requirementCodes: ['PSA', 'GOOD_MORAL'] })];
    show();
    expect(await screen.findByText('Already accepted: Good Moral. The applicant is no longer asked for it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make a new code' }));
    await screen.findByText('ABCD-EFGH-JKLM');
    expect(posts[0][1]).toEqual({ details: ['identity'], requirementCodes: ['PSA'], message: 'Fix the birth date.', version: 3 });
  });

  it('offers only to cancel when everything asked for was accepted', async () => {
    corrections = [waiting({ details: [], requirementCodes: ['GOOD_MORAL'] })];
    show();
    expect(await screen.findByText(/Everything asked for has been accepted/)).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the applicant until/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a new code' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }));
    expect(await screen.findByRole('button', { name: 'Create code' })).toBeInTheDocument();
  });

  it.each(['rejected', 'withdrawn', 'enrolled'])('does not wait for the applicant once the application is %s', async status => {
    detail.status = status;
    corrections = [waiting()];
    show();
    expect(await screen.findByText(/already enrolled or closed/)).toBeInTheDocument();
    expect(screen.getByText('The code no longer works')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for the applicant until/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make a new code' })).not.toBeInTheDocument();
  });

  it('explains when details cannot be asked for, and when nothing can', async () => {
    detail.status = 'pre_enlisted';
    detail.workflow.checklist.studentId = 5;
    show();
    expect(await screen.findByText(/This student already has a record/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Phone and email')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Birth Certificate/)).toBeInTheDocument();
    cleanup();
    detail.status = 'enrolled';
    show();
    expect(await screen.findByText(/already enrolled or closed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create code' })).not.toBeInTheDocument();
  });

  it('keeps the message after a refusal, and loads nothing before the tab is opened', async () => {
    show('requirements');
    await screen.findByRole('button', { name: 'Edit PSA' });
    expect(apiRequest.mock.calls.some(([path]) => path.endsWith('/corrections'))).toBe(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Corrections' }));
    fireEvent.change(await screen.findByLabelText('What should be corrected?'), { target: { value: 'New photo, please' } });
    refuse = 'Application changed. Reload before asking for a correction.';
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Application changed');
    expect(screen.getByLabelText('What should be corrected?')).toHaveValue('New photo, please');
  });
});
