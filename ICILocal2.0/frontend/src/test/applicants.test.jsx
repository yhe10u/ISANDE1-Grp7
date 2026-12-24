import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import ApplicantsScreen from '../enrollment/ApplicantsScreen.jsx';
import { nextStep } from '../enrollment/EnrollmentScreens.jsx';
import { lastUpdated, parseStamp, relativeDay } from '../enrollment/applicantDates.js';
import { apiRequest } from '../api.js';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));

const catalogs = {
  campuses: [{ id: 1, name: 'Iligan Main' }, { id: 2, name: 'Bugo' }],
  terms: [{ id: 2, name: 'Semester 1', academicYear: '2026-2027' }, { id: 3, name: 'Semester 2', academicYear: '2026-2027' }],
  programs: [{ id: 3, code: 'STEM', name: 'STEM', category: 'SHS' }],
  vouchers: [],
};
const row = (id, firstName, lastName, extra = {}) => ({
  id, applicationNumber: `APP-${id}`, firstName, lastName, name: `${firstName} ${lastName}`, lrn: null, campus: 'Iligan Main', program: 'STEM',
  submittedAt: '2026-06-01', status: 'submitted', requirementsStatus: 'Pending', requirementsSubmitted: 1, requirementsMandatory: 4,
  attendancePresent: false, sectionId: null, ...extra,
});
const baseRows = [
  row(10, 'Ana', 'Santos', { lrn: '123456789012' }),
  row(11, 'Ben', 'Cruz', { status: 'pre_enlisted', requirementsStatus: 'Complete', requirementsSubmitted: 4 }),
  row(12, 'Cara', 'Lim', { status: 'duplicate_flag' }),
  row(13, 'Dan', 'Uy', { status: 'pre_enlisted' }),
  row(14, 'Eve', 'Go', { status: 'enrolled', sectionId: 30, requirementsSubmitted: undefined, requirementsMandatory: undefined, requirementsStatus: 'Complete' }),
];
const totals = { '': 42, submitted: 9, pre_enlisted: 12, duplicate_flag: 2, enrolled: 19 };
let rows, total;

const detail = (id, extra = {}) => {
  const found = baseRows.find(item => item.id === id);
  return {
    id, firstName: found.firstName, lastName: found.lastName, applicationNumber: found.applicationNumber, category: 'new', status: found.status, lrn: found.lrn,
    campusId: 1, termId: 2, programId: 3, phone: '09170000001', email: 'ana@example.invalid', voucher: 'QVR', submittedAt: '2026-06-01', profile: { guardians: [] },
    workflow: {
      application: { id }, attendancePresent: false, enrollment: found.sectionId ? { sectionId: found.sectionId, section: 'STEM A' } : null, voucherState: { code: 'QVR', status: 'pending' },
      checklist: { applicationId: id, studentId: null, summary: { overallStatus: 'Pending', submitted: 1, mandatoryTotal: 4, missing: 0, invalid: 0 }, items: [{ code: 'PSA', name: 'PSA Birth Certificate', mandatory: true, status: 'pending', version: 0, notes: null }] },
    },
    ...extra,
  };
};

const calls = () => apiRequest.mock.calls.map(([path]) => path).filter(path => path.startsWith('/api/enrollment/applications?'));
const directoryQueries = () => calls().map(path => new URLSearchParams(path.split('?')[1])).filter(params => params.get('size') === '25');
const lastQuery = () => directoryQueries().at(-1);

let goBack;
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  goBack = () => act(() => { navigate(-1); });
  return <output data-testid="location">{location.pathname + location.search}</output>;
}
const where = () => screen.getByTestId('location').textContent;
const show = (path = '/enrollment/queue') => render(<MemoryRouter initialEntries={[path]}><ApplicantsScreen /><Where /></MemoryRouter>);
/** As `show`, arriving from another page, so Back has somewhere to go. */
const showAfter = (path = '/enrollment/queue') => render(<MemoryRouter initialEntries={['/previous', path]} initialIndex={1}><ApplicantsScreen /><Where /></MemoryRouter>);
const tableRow = async name => (await screen.findByRole('button', { name })).closest('tr');
const tabs = () => screen.getByRole('group', { name: 'Filter by application status' });

beforeEach(() => {
  rows = baseRows;
  total = baseRows.length;
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  apiRequest.mockImplementation(async (path, options = {}) => {
    if (options.method === 'PUT') return {};
    if (path.endsWith('/reference-data')) return catalogs;
    if (path.startsWith('/api/enrollment/applications?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      if (params.get('size') === '1') return { items: [], total: totals[params.get('status')] + (params.get('termId') ? 100 : 0) };
      return { items: rows, total };
    }
    if (path.includes('/requirements/audit')) return { items: [], total: 0 };
    const id = path.match(/^\/api\/intake\/applications\/(\d+)$/)?.[1];
    if (id) return detail(Number(id));
    throw new Error(`Unexpected ${path}`);
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Applicants list', () => {
  it('picks one next step per applicant state', () => {
    const step = (statusCode, extra = {}) => nextStep({ statusCode, requirements: 'Pending', attendancePresent: false, sectionId: null, ...extra });
    expect(step('submitted')).toBe('Review & pre-enlist');
    expect(step('under_review')).toBe('Review & pre-enlist');
    expect(step('duplicate_flag')).toBe('Resolve duplicate');
    expect(step('pre_enlisted')).toBe('Open checklist');
    expect(step('pre_enlisted', { requirements: 'Complete' })).toBe('Record attendance');
    expect(step('pre_enlisted', { requirements: 'Complete', attendancePresent: true })).toBe('Confirm enrollment');
    expect(step('enrolled')).toBe('Place in section');
    expect(step('enrolled', { sectionId: 30 })).toBe('View record');
    expect(step('withdrawn')).toBe('View record');
  });

  it('shows name, program, campus and LRN, a documents meter, status and a next-step link, without application IDs', async () => {
    show();
    const ana = await tableRow('Santos, Ana');
    expect(screen.getByRole('table', { name: 'Applicants' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Applicant', 'Documents', 'Voucher', 'Status', 'Updated', 'Next step']);
    expect(within(ana).getByText('STEM · Iligan Main · LRN 123456789012')).toBeInTheDocument();
    expect(within(ana).getByRole('meter', { name: 'Documents for Ana Santos' })).toHaveAttribute('aria-valuetext', '1 of 4 documents');
    expect(within(ana).getByText('1 of 4')).toBeInTheDocument();
    expect(within(ana).getByText('Submitted')).toBeInTheDocument();
    expect(within(ana).getByRole('link', { name: 'Review & pre-enlist: Ana Santos' })).toHaveAttribute('href', '/enrollment/applicants/10');
    const ben = await tableRow('Cruz, Ben');
    expect(within(ben).getByText('STEM · Iligan Main · No LRN')).toBeInTheDocument();
    expect(within(ben).getByRole('link', { name: 'Record attendance: Ben Cruz' })).toHaveAttribute('href', '/enrollment/applicants/11');
    expect(within(await tableRow('Lim, Cara')).getByRole('link', { name: 'Resolve duplicate: Cara Lim' })).toBeInTheDocument();
    expect(within(await tableRow('Uy, Dan')).getByRole('link', { name: 'Open checklist: Dan Uy' })).toHaveAttribute('href', '/enrollment/queue?applicationId=13&tab=requirements');
    expect(screen.queryByText('APP-10')).not.toBeInTheDocument();
  });

  it('shows nothing when the only step is viewing the record, and the status word when document counts are missing', async () => {
    show();
    const eve = await tableRow('Go, Eve');
    expect(within(eve).queryByRole('link')).not.toBeInTheDocument();
    expect(within(eve).getAllByRole('cell').at(-1)).toBeEmptyDOMElement();
    expect(within(eve).queryByRole('meter')).not.toBeInTheDocument();
    expect(within(eve).getByText('Complete')).toBeInTheDocument();
  });

  it('has one primary action and keeps the directory request a snapshot', async () => {
    show();
    await tableRow('Santos, Ana');
    expect(screen.getByRole('heading', { level: 1, name: 'Applicants' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New applicant' })).toHaveAttribute('href', '/enrollment/intake');
    expect(apiRequest.mock.calls.find(([path]) => path.includes('size=25'))[1]).toMatchObject({ snapshot: true });
    expect(screen.getByText('5 matching')).toBeInTheDocument();
  });

  it('filters by status tab, with counts, and offers the statuses without a tab', async () => {
    show();
    await tableRow('Santos, Ana');
    const group = tabs();
    expect(within(group).getAllByRole('button').map(button => button.textContent.replace(/\s*\d+$/, ''))).toEqual(['All', 'Needs review', 'Pre-enlisted', 'Enrolled', 'Duplicates']);
    await waitFor(() => expect(within(group).getByRole('button', { name: /Needs review/ })).toHaveTextContent('9'));
    expect(within(group).getByRole('button', { name: /All/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: /Duplicates/ }));
    expect(within(group).getByRole('button', { name: /Duplicates/ })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(lastQuery().get('status')).toBe('duplicate_flag'));
    const other = screen.getByLabelText('Other status');
    expect(within(other).getAllByRole('option').map(option => option.textContent)).toEqual(['All', 'For review', 'Rejected', 'Withdrawn']);
    fireEvent.change(other, { target: { value: 'withdrawn' } });
    await waitFor(() => expect(lastQuery().get('status')).toBe('withdrawn'));
    for (const button of within(group).getAllByRole('button')) expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Clear Other status filter' }));
    await waitFor(() => expect(lastQuery().get('status')).toBe(''));
    expect(within(group).getByRole('button', { name: /All/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('recounts the tabs for the chosen campus and term', async () => {
    show();
    await tableRow('Santos, Ana');
    await screen.findByRole('option', { name: '2026-2027 / Semester 2' });
    fireEvent.change(screen.getByLabelText('Term'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Campus'), { target: { value: '2' } });
    await waitFor(() => expect(within(tabs()).getByRole('button', { name: /Duplicates/ })).toHaveTextContent('102'));
    expect(calls().some(path => path.includes('size=1') && path.includes('status=duplicate_flag') && path.includes('campusId=2') && path.includes('termId=3'))).toBe(true);
  });

  it.each([
    ['Term', 'termId', '2'], ['Campus', 'campusId', '2'], ['Program', 'programId', '3'], ['Voucher', 'voucherStatus', 'verified'],
    ['Documents', 'requirementsStatus', 'Open'], ['Documents', 'requirementsStatus', 'Incomplete'], ['Other status', 'status', 'rejected'],
    ['Search applicants', 'search', 'Santos'],
  ])('sends the %s filter as %s=%s from the first page', async (label, param, value) => {
    total = 60;
    show();
    await tableRow('Santos, Ana');
    await screen.findByRole('option', { name: 'Bugo' });
    await screen.findByRole('option', { name: 'STEM' });
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(lastQuery().get('page')).toBe('1'));
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    await waitFor(() => expect(lastQuery().get(param)).toBe(value));
    expect(lastQuery().get('page')).toBe('0');
  });

  it('clears every filter at once', async () => {
    show('/enrollment/queue?status=submitted&requirements=Complete');
    await tableRow('Santos, Ana');
    await screen.findByRole('option', { name: 'Bugo' });
    fireEvent.change(screen.getByLabelText('Campus'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Search applicants'), { target: { value: 'Ana' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Search applicants')).toHaveFocus();
    expect(where()).toBe('/enrollment/queue');
    await waitFor(() => {
      for (const param of ['status', 'campusId', 'search']) expect(lastQuery().get(param)).toBe('');
      expect(lastQuery().has('requirementsStatus')).toBe(false);
    });
  });

  it('shows an empty state and an error with a reload', async () => {
    rows = []; total = 0;
    show();
    expect(await screen.findByRole('heading', { name: 'No applicants yet' })).toBeInTheDocument();
    const original = apiRequest.getMockImplementation();
    apiRequest.mockImplementation((path, options) => path.includes('size=25') ? Promise.reject(new Error('Directory unavailable.')) : original(path, options));
    fireEvent.change(screen.getByLabelText('Documents'), { target: { value: 'Open' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Directory unavailable.');
    apiRequest.mockImplementation(original);
    fireEvent.click(screen.getByRole('button', { name: 'Reload records' }));
    expect(await screen.findByRole('heading', { name: 'No matching applicants' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a voucher chip per row, and a dash without a voucher (ICI2-114)', async () => {
    rows = [
      row(20, 'Lia', 'Reyes', { voucher: 'QVR', voucherStatus: 'verified' }),
      row(21, 'Noel', 'Tan', { voucher: 'REGULAR', voucherStatus: 'not_applicable' }),
      row(22, 'Mia', 'Ong'),
    ];
    show();
    expect(within(await tableRow('Reyes, Lia')).getByText('QVR · Verified')).toBeInTheDocument();
    expect(within(await tableRow('Tan, Noel')).getByText('REGULAR · Cashiering')).toBeInTheDocument();
    expect(within(await tableRow('Ong, Mia')).getAllByRole('cell')[2]).toHaveTextContent('—');
  });

  it('does not claim there are no applicants while a cleared search is still settling', async () => {
    const original = apiRequest.getMockImplementation();
    apiRequest.mockImplementation(async (path, options) => path.includes('search=zzz') ? { items: [], total: 0 } : original(path, options));
    show();
    await tableRow('Santos, Ana');
    fireEvent.change(screen.getByLabelText('Search applicants'), { target: { value: 'zzz' } });
    expect(await screen.findByRole('heading', { name: 'No matching applicants' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByRole('heading', { name: 'No applicants yet' })).not.toBeInTheDocument();
    await tableRow('Santos, Ana');
  });

  it('switches row density', async () => {
    show();
    await tableRow('Santos, Ana');
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByRole('table')).toHaveClass('is-compact');
  });
});

describe('Applicant drawer', () => {
  it('opens on Summary from the name, with the record facts and next step, and returns focus', async () => {
    show('/enrollment/queue?status=submitted');
    const name = await screen.findByRole('button', { name: 'Santos, Ana' });
    fireEvent.click(name);
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    expect(where()).toBe('/enrollment/queue?status=submitted&applicationId=10&tab=summary');
    expect(within(drawer).getByText('APP-10 · LRN 123456789012')).toBeInTheDocument();
    expect(within(drawer).getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    const panel = await within(drawer).findByRole('tabpanel', { name: 'Summary' });
    await within(panel).findByText('Status');
    const facts = Object.fromEntries([...panel.querySelectorAll('dl > div')].map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent]));
    expect(facts).toMatchObject({ Status: 'Submitted', Category: 'New', Program: 'STEM', Campus: 'Iligan Main', Term: '2026-2027 / Semester 1', Documents: '1 of 4', Voucher: 'QVR · Pending', Phone: '09170000001', Email: 'ana@example.invalid' });
    expect(facts.Submitted).toContain('2026');
    expect(facts).not.toHaveProperty('Section');
    expect(within(drawer).getByRole('link', { name: 'Review & pre-enlist' })).toHaveAttribute('href', '/enrollment/applicants/10');
    expect(within(drawer).getByRole('link', { name: 'Open full record' })).toHaveAttribute('href', '/enrollment/applicants/10');
    // The checklist and its history are not loaded until asked for.
    expect(apiRequest.mock.calls.some(([path]) => path.includes('/requirements/audit'))).toBe(false);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where()).toBe('/enrollment/queue?status=submitted');
    expect(name).toHaveFocus();
  });

  it.each([
    ['the name button', 'button', 'Santos, Ana'],
    ['the Open checklist link', 'link', 'Open checklist: Dan Uy'],
  ])('leaves no extra history entry after closing a drawer opened from %s', async (_, role, name) => {
    showAfter('/enrollment/queue?status=submitted');
    fireEvent.click(await screen.findByRole(role, { name }));
    const drawer = await screen.findByRole('dialog');
    // Changing tab keeps the entry marked as one to step back over.
    const other = within(drawer).getByRole('tab', { selected: false });
    fireEvent.click(other);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where()).toBe('/enrollment/queue?status=submitted');
    goBack();
    expect(where()).toBe('/previous');
  });

  it('steps back only once when the drawer is asked to close twice', async () => {
    showAfter();
    fireEvent.click(await screen.findByRole('button', { name: 'Santos, Ana' }));
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    act(() => {
      drawer.dispatchEvent(new Event('cancel', { cancelable: true }));
      drawer.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where()).toBe('/enrollment/queue');
  });

  it('closes a linked drawer in place, keeping the page before it one Back away', async () => {
    showAfter('/enrollment/queue?applicationId=10');
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where()).toBe('/enrollment/queue');
    goBack();
    expect(where()).toBe('/previous');
  });

  it('lets Escape close the drawer when the contact popover was left open on the other tab', async () => {
    show('/enrollment/queue?applicationId=10&tab=requirements');
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Contact for follow-up' }));
    fireEvent.keyDown(within(drawer).getByRole('tab', { name: 'Requirements' }), { key: 'ArrowLeft' });
    const summary = within(drawer).getByRole('tab', { name: 'Summary' });
    expect(summary).toHaveFocus();
    // Not prevented, so the browser goes on to cancel the dialog.
    expect(fireEvent.keyDown(summary, { key: 'Escape' })).toBe(true);
    expect(summary).toHaveFocus();
  });

  it('keeps an unsaved credential edit while moving between tabs', async () => {
    show('/enrollment/queue?applicationId=10&tab=requirements');
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Edit PSA' }));
    fireEvent.change(within(drawer).getByLabelText('Verification notes: PSA'), { target: { value: 'Half typed' } });
    fireEvent.keyDown(within(drawer).getByRole('tab', { name: 'Requirements' }), { key: 'ArrowLeft' });
    expect(where()).toBe('/enrollment/queue?applicationId=10&tab=summary');
    expect(within(drawer).queryByRole('tabpanel', { name: 'Requirements' })).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Requirements' }));
    expect(within(drawer).getByLabelText('Verification notes: PSA')).toHaveValue('Half typed');
  });

  it('opens from anywhere in the row, but leaves the next-step link to itself', async () => {
    show();
    const ana = await tableRow('Santos, Ana');
    fireEvent.click(within(ana).getByText('STEM · Iligan Main · LRN 123456789012'));
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    expect(ana).toHaveAttribute('aria-current', 'true');
    act(() => { drawer.dispatchEvent(new Event('cancel', { cancelable: true })); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(ana).getByRole('button', { name: 'Santos, Ana' })).toHaveFocus();
    fireEvent.click(within(ana).getByRole('link', { name: 'Review & pre-enlist: Ana Santos' }));
    expect(where()).toBe('/enrollment/applicants/10');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens Requirements from the Open checklist link and returns focus to it', async () => {
    show();
    const link = await screen.findByRole('link', { name: 'Open checklist: Dan Uy' });
    fireEvent.click(link);
    const drawer = await screen.findByRole('dialog', { name: 'Dan Uy' });
    expect(within(drawer).getByRole('tab', { name: 'Requirements' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(link).toHaveFocus();
  });

  it('turns the Open checklist step on Summary into a move to the Requirements tab', async () => {
    show('/enrollment/queue?applicationId=13&tab=summary');
    const drawer = await screen.findByRole('dialog', { name: 'Dan Uy' });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Open checklist' }));
    expect(where()).toBe('/enrollment/queue?applicationId=13&tab=requirements');
    expect(within(drawer).getByRole('tab', { name: 'Requirements' })).toHaveFocus();
    expect(within(drawer).getByRole('link', { name: 'Continue to attendance' })).toHaveAttribute('href', '/enrollment/attendance?applicationId=13');
  });

  it('offers no primary step for a finished record', async () => {
    show('/enrollment/queue?applicationId=14');
    const drawer = await screen.findByRole('dialog', { name: 'Eve Go' });
    await within(drawer).findByText('Status');
    expect(within(drawer).getByText('STEM A')).toBeInTheDocument();
    const footer = drawer.querySelector('.ui-drawer-foot');
    expect([...footer.children].map(child => child.textContent)).toEqual(['Open full record']);
  });

  it('ignores an application id that is not a number', async () => {
    show('/enrollment/queue?applicationId=abc&tab=requirements');
    await tableRow('Santos, Ana');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('focuses the applicant’s row after closing a deep link', async () => {
    show('/enrollment/queue?applicationId=10&tab=summary');
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    await screen.findByText('5 matching');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Santos, Ana' })).toHaveFocus());
  });

  it('reloads the list and counts after a save, keeping rows on screen, and falls back to search if the row is gone', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Santos, Ana' }));
    const drawer = await screen.findByRole('dialog', { name: 'Ana Santos' });
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Requirements' }));
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Edit PSA' }));
    const before = calls();
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const original = apiRequest.getMockImplementation();
    apiRequest.mockImplementation(async (path, options) => {
      if (path.includes('size=25')) await held;
      return original(path, options);
    });
    rows = baseRows.slice(1);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save PSA' }));
    await within(drawer).findByText('Document verification saved.');
    await waitFor(() => expect(calls().slice(before.length).filter(path => path.includes('size=1'))).toHaveLength(5));
    expect(screen.getByRole('button', { name: 'Santos, Ana' })).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Santos, Ana' })).toHaveFocus());
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Santos, Ana' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('Search applicants')).toHaveFocus());
  });
});

describe('Updated column dates', () => {
  const now = new Date(2026, 11, 22, 9, 0);
  it('takes the later change and falls back to the submission date', () => {
    const row = { submittedAt: '2026-06-01', updatedAt: '2026-12-20T03:00:00.000+00:00', requirementsUpdatedAt: '2026-12-21T12:00:00.000+00:00' };
    expect(lastUpdated(row).getTime()).toBe(Date.parse('2026-12-21T12:00:00Z'));
    expect(lastUpdated({ ...row, requirementsUpdatedAt: null }).getTime()).toBe(Date.parse('2026-12-20T03:00:00Z'));
    const fallback = lastUpdated({ submittedAt: '2026-06-01' });
    expect([fallback.getFullYear(), fallback.getMonth(), fallback.getDate()]).toEqual([2026, 5, 1]);
    expect(lastUpdated({})).toBeNull();
  });
  it('reads a plain date as a local day west of UTC too', () => {
    vi.stubEnv('TZ', 'America/New_York');
    try {
      // Guards the guard: in this zone, reading the plain date as UTC gives 31 May.
      expect(new Date('2026-06-01').getDate()).toBe(31);
      const june = parseStamp('2026-06-01');
      expect([june.getFullYear(), june.getMonth(), june.getDate()]).toEqual([2026, 5, 1]);
      expect(relativeDay(lastUpdated({ submittedAt: '2026-12-22' }), new Date(2026, 11, 22, 9, 0))).toBe('Today');
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('names today and yesterday by local calendar day', () => {
    expect(relativeDay(new Date(2026, 11, 22, 0, 1), now)).toBe('Today');
    expect(relativeDay(new Date(2026, 11, 21, 23, 59), now)).toBe('Yesterday');
    expect(relativeDay(lastUpdated({ submittedAt: '2026-12-22' }), now)).toBe('Today');
    expect(relativeDay(new Date(2026, 5, 1), now)).toMatch(/Jun.*1.*2026/);
    expect(relativeDay(null, now)).toBe('—');
  });
});
