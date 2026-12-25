import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ReturningStudents from '../enrollment/ReturningStudents.jsx';
import { shortages } from '../enrollment/MoveToNewTerm.jsx';
import { latestApproved } from '../enrollment/ConfirmArrivals.jsx';
import { apiRequest } from '../api.js';
import { canAccessPath, navGroupsFor } from '../routes/routeConfig.js';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));
const auth = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext.jsx', () => ({ useAuth: auth }));

const reference = {
  campuses: [{ id: 1, name: 'Iligan Main' }], programs: [{ id: 3, name: 'STEM' }],
  terms: [
    { id: 9, name: 'Old one', academicYear: '2001-2002', startsOn: '2001-06-01', endsOn: '2001-10-31' },
    { id: 10, name: 'Semester 1', academicYear: '2098-2099', startsOn: '2098-06-01', endsOn: '2098-10-31' },
    { id: 11, name: 'Semester 2', academicYear: '2098-2099', startsOn: '2098-11-01', endsOn: '2099-03-31' },
    { id: 12, name: 'Semester 1', academicYear: '2099-2100', startsOn: '2099-06-01', endsOn: '2099-10-31' },
  ],
};
const person = (id, group, extra = {}) => ({ enrollmentId: id, version: 0, studentNumber: `S-${id}`, name: `Student ${String(id).padStart(3, '0')}`, program: 'STEM', fromSection: 'STEM 11-A', fromLevel: '11', toLevel: '12', toSectionId: 30, toSection: 'STEM 12-A', group, reasons: [], ...extra });
const applicant = (id, extra = {}) => ({ id, name: `Ana L${id}`, firstName: 'Ana', lastName: `L${id}`, version: 2, studentNumber: `S-${id}`, program: 'STEM', requirementsStatus: 'Complete', enrollmentId: 500 + id, enrollmentVersion: 1, enrollmentStatus: 'provisional', sectionId: 30, section: 'STEM 12-A', status: 'pre_enlisted', ...extra });
let items, arrivals, approved, posts, answer;
const calls = part => apiRequest.mock.calls.map(([path]) => path).filter(path => path.includes(part));

beforeEach(() => {
  posts = []; approved = { configured: true, startsOn: '2026-01-05', endsOn: '2026-01-09' }; answer = null;
  auth.mockReturnValue({ roles: ['registrar'] });
  items = [person(1, 'ready'), person(2, 'ready'), person(3, 'check', { reasons: [{ code: 'OPEN_INC', text: 'Has 1 open INC.' }, { code: 'NO_GRADE', text: 'Has 1 class with no submitted grade.' }] }),
    person(4, 'cannot', { toSectionId: null, toSection: null, reasons: [{ code: 'FINISHED', text: 'Finished Grade 12.' }] }), person(5, 'done', { toSectionId: null })];
  arrivals = [applicant(3), applicant(1), applicant(2, { requirementsStatus: 'Incomplete' }), applicant(4, { requirementsStatus: 'Incomplete', enrollmentId: null, enrollmentStatus: null, enrollmentVersion: null, sectionId: null, section: null })];
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  apiRequest.mockImplementation(async (path, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push({ path, body });
      if (answer) return answer(path, body, posts.length);
      return { results: body.students.map(row => (row.enrollmentId
        ? { enrollmentId: row.enrollmentId, result: 'moved', section: 'STEM 12-A', reason: null }
        : { applicationId: row.applicationId, result: path.endsWith('release') ? 'released' : 'confirmed', reason: null })) };
    }
    if (path.includes('/reference-data')) return reference;
    if (path.startsWith('/api/sections?')) return { items: [{ id: 30, name: 'STEM 12-A', programId: 3, available: 1 }], total: 1 };
    if (path.includes('/re-enrollment/preview')) return { change: 'new_year', failingMarkSet: false, neverEnrolled: 2, counts: { ready: 2, check: 1, cannot: 1, done: 1 }, sections: [{ id: 30, name: 'STEM 12-A', free: 1, hasClasses: true }], items };
    if (path.startsWith('/api/enrollment/applications?')) return { items: arrivals, total: arrivals.length };
    if (path.includes('/attendance-window')) return approved;
    throw new Error(`Unexpected ${path}`);
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const set = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open() {
  const view = render(<MemoryRouter><ReturningStudents /></MemoryRouter>);
  await screen.findByLabelText('Old term');
  return view;
}
async function preview() {
  const view = await open();
  set('Old term', '11'); set('New term', '12');
  await screen.findByRole('option', { name: 'STEM 12-A, 1 free' });
  set('New section', '30');
  fireEvent.click(screen.getByRole('button', { name: 'Show students' }));
  await screen.findByRole('table', { name: 'Ready' });
  return view;
}
async function moveChosen(name) {
  fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }));
}
async function openArrivals() {
  const view = await open();
  fireEvent.click(screen.getByRole('tab', { name: 'Confirm arrivals' }));
  set('Term', '12');
  await screen.findByRole('table', { name: 'Students to confirm' });
  return view;
}

describe('Returning students, move to a new term', () => {
  it('ticks the ready students only and shows the counts and notices', async () => {
    await preview();
    for (const [label, count] of [['Ready', 2], ['Check first', 1], ['Cannot move', 1], ['Already done', 1]]) expect(screen.getByRole('button', { name: new RegExp(`^${label} ?${count}$`) })).toBeInTheDocument();
    expect(screen.getByLabelText('Choose Student 001')).toBeChecked();
    expect(screen.getByText(/No failing mark is set/)).toBeInTheDocument();
    expect(screen.getByText(/2 active students of this campus have no enrollment/)).toBeInTheDocument();
    expect(screen.getByText(/STEM 12-A is short of 1 seat\. 1 will have no section and must be placed one by one after confirmation\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Check first ?1$/ }));
    expect(screen.getByLabelText('Choose Student 003')).not.toBeChecked();
    expect(screen.getByText('Has 1 open INC.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cannot move ?1$/ }));
    expect(screen.getByText('Finished Grade 12.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Choose Student 004')).not.toBeInTheDocument();
  });

  it('offers only later terms, and the same section name only inside one school year', async () => {
    await open();
    set('Old term', '10');
    expect(within(screen.getByLabelText('New term')).getAllByRole('option').map(option => option.value)).toEqual(['', '11', '12']);
    set('New term', '11');
    expect(screen.getByLabelText('New section')).toHaveValue('same_name');
    set('New term', '12');
    expect(screen.getByLabelText('New section')).toHaveValue('');
    expect(screen.queryByRole('option', { name: 'Same section name' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show students' })).toBeDisabled();
  });

  it('clears the list when a choice changes', async () => {
    await preview();
    set('Program', '3');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
  });

  it('sends the version, section and accepted notes, then shows the result', async () => {
    await preview();
    fireEvent.click(screen.getByRole('button', { name: /^Check first ?1$/ }));
    fireEvent.click(screen.getByLabelText('Choose Student 003'));
    answer = (path, body) => ({ results: body.students.map(row => row.enrollmentId === 2 ? { enrollmentId: 2, result: 'skipped', section: null, reason: 'The old record changed. Show the students again.' } : { enrollmentId: row.enrollmentId, result: 'moved', section: 'STEM 12-A', reason: null }) });
    await moveChosen('Move 3 students');
    expect(await screen.findByText('2 places are held.')).toBeInTheDocument();
    expect(posts).toEqual([{ path: '/api/enrollment/re-enrollment', body: { campusId: 1, sourceTermId: 11, targetTermId: 12, students: [
      { enrollmentId: 1, version: 0, sectionId: 30, accepted: [] }, { enrollmentId: 2, version: 0, sectionId: 30, accepted: [] }, { enrollmentId: 3, version: 0, sectionId: 30, accepted: ['OPEN_INC', 'NO_GRADE'] }] } }]);
    expect(screen.getByRole('link', { name: 'Teacher & Adviser Assignments' })).toHaveAttribute('href', '/academic/assignments?termId=12&campusId=1');
    fireEvent.click(screen.getByRole('button', { name: /^Ready ?1$/ }));
    expect(screen.getByText(/Not moved\. The old record changed/)).toBeInTheDocument();
    expect(screen.getByLabelText('Choose Student 002')).not.toBeChecked();
    expect(screen.getByRole('button', { name: /^Already done ?3$/ })).toBeInTheDocument();
  });

  it('tells an administrator who can change the classes, without a link they cannot open', async () => {
    auth.mockReturnValue({ roles: ['admin'] });
    await preview();
    await moveChosen('Move 2 students');
    expect(await screen.findByText(/A Registrar can add the new students to them in Teacher & Adviser Assignments\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Teacher & Adviser Assignments' })).not.toBeInTheDocument();
  });

  it('works in groups of 100, keeps what was saved when a group fails, and goes on from there', async () => {
    items = Array.from({ length: 250 }, (_, index) => person(index + 1, 'ready'));
    await preview();
    expect(screen.getAllByLabelText(/^Choose Student/)).toHaveLength(50);
    answer = (path, body, call) => { if (call === 3) throw new Error('Connection lost.'); return { results: body.students.map(row => ({ enrollmentId: row.enrollmentId, result: 'moved', section: 'STEM 12-A', reason: null })) }; };
    await moveChosen('Move 250 students');
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost. 50 students not moved yet.');
    expect(posts.map(post => post.body.students.length)).toEqual([100, 100, 50]);
    expect(screen.getByText('200 places are held.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('250 places are held.')).toBeInTheDocument();
    expect(posts[3].body.students.map(row => row.enrollmentId)).toEqual(posts[2].body.students.map(row => row.enrollmentId));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('counts missing seats for each section', () => {
    expect(shortages([person(1, 'ready'), person(2, 'ready'), person(3, 'ready', { toSectionId: null })], [{ id: 30, name: 'A', free: -1 }, { id: 31, name: 'B', free: 5 }])).toEqual([{ id: 30, name: 'A', free: -1, short: 2 }]);
  });
});

describe('Returning students, confirm arrivals', () => {
  it('lists everyone by last name with nothing ticked, and links incomplete documents to the checklist', async () => {
    await openArrivals();
    expect(within(screen.getByRole('table')).getAllByText(/^L\d, Ana$/).map(node => node.textContent)).toEqual(['L1, Ana', 'L2, Ana', 'L3, Ana', 'L4, Ana']);
    expect(screen.getByLabelText('Choose L1, Ana')).not.toBeChecked();
    expect(screen.queryByLabelText('Choose L4, Ana')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open checklist: L4, Ana' })).toHaveAttribute('href', '/enrollment/queue?applicationId=4&tab=requirements');
    set('Section', 'none');
    expect(within(screen.getByRole('table')).getAllByText(/^L\d, Ana$/).map(node => node.textContent)).toEqual(['L4, Ana']);
  });

  it('confirms only students with complete documents and shows why one was refused', async () => {
    await openArrivals();
    set('Date present', '2026-01-05');
    fireEvent.click(screen.getByLabelText('Choose all 2 with complete documents'));
    fireEvent.click(screen.getByLabelText('Choose L2, Ana'));
    expect(screen.getByText(/3 students chosen\. 1 cannot be confirmed yet\./)).toBeInTheDocument();
    answer = (path, body) => ({ results: body.students.map(row => row.applicationId === 3 ? { applicationId: 3, result: 'skipped', reason: 'Marked absent on this date.' } : { applicationId: row.applicationId, result: 'confirmed', reason: null }) });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 students' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm present students' }));
    expect(await screen.findByText('1 student confirmed.')).toBeInTheDocument();
    expect(posts).toEqual([{ path: '/api/enrollment/arrivals/confirm', body: { date: '2026-01-05', students: [{ applicationId: 1, version: 2 }, { applicationId: 3, version: 2 }] } }]);
    expect(await screen.findByText('Marked absent on this date.')).toBeInTheDocument();
    await waitFor(() => expect(calls('/enrollment/applications?')).toHaveLength(2));
  });

  it('starts on the last approved day and shows the approved dates', async () => {
    await openArrivals();
    expect(await screen.findByText('First-week dates: Jan 5, 2026 to Jan 9, 2026.')).toBeInTheDocument();
    expect(screen.getByLabelText('Date present')).toHaveValue('2026-01-09');
    set('Date present', '2026-01-06');
    const panel = within(screen.getByRole('tabpanel', { name: 'Confirm arrivals' }));
    fireEvent.change(panel.getByLabelText('Program'), { target: { value: '3' } });
    await screen.findByRole('table', { name: 'Students to confirm' });
    expect(screen.getByLabelText('Date present')).toHaveValue('2026-01-06');
    set('Term', '11');
    await waitFor(() => expect(screen.getByLabelText('Date present')).toHaveValue('2026-01-09'));
  });

  it('picks today only inside the approved dates', () => {
    const week = { configured: true, startsOn: '2026-06-08', endsOn: '2026-06-12', orientationStartsOn: '2026-06-01', orientationEndsOn: '2026-06-02' };
    expect(latestApproved(week, '2026-06-10')).toBe('2026-06-10');
    expect(latestApproved(week, '2026-06-20')).toBe('2026-06-12');
    expect(latestApproved(week, '2026-06-05')).toBe('2026-06-02');
    expect(latestApproved(week, '2026-05-01')).toBe('');
    expect(latestApproved({ configured: false, version: 0 }, '2026-06-10')).toBe('');
    expect(latestApproved(null, '2026-06-10')).toBe('');
  });

  it('shows who is already marked present', async () => {
    arrivals[1].attendancePresent = true;
    await openArrivals();
    expect(within(screen.getByRole('row', { name: /L1, Ana/ })).getByText('Already marked present.')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /L3, Ana/ })).queryByText('Already marked present.')).not.toBeInTheDocument();
  });

  it('clears the list of the first tab after a place is given back, and keeps its choices', async () => {
    await preview();
    fireEvent.click(screen.getByRole('tab', { name: 'Confirm arrivals' }));
    expect(screen.getByRole('table', { name: 'Ready', hidden: true })).toBeInTheDocument();
    const panel = within(screen.getByRole('tabpanel', { name: 'Confirm arrivals' }));
    fireEvent.change(panel.getByLabelText('Term'), { target: { value: '12' } });
    fireEvent.click(await panel.findByLabelText('Choose L2, Ana'));
    fireEvent.click(panel.getByRole('button', { name: 'Give back 1 place' }));
    fireEvent.change(await panel.findByLabelText('Reason'), { target: { value: 'Moved away' } });
    fireEvent.click(panel.getByRole('button', { name: 'Give back' }));
    await panel.findByText('1 student gave back a place.');
    fireEvent.click(screen.getByRole('tab', { name: 'Move to a new term' }));
    expect(screen.queryByRole('table', { name: 'Ready' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Old term')).toHaveValue('11');
    await waitFor(() => expect(screen.getByLabelText('New section')).toHaveValue('30'));
    fireEvent.click(screen.getByRole('button', { name: 'Show students' }));
    expect(await screen.findByRole('table', { name: 'Ready' })).toBeInTheDocument();
  });

  it('gives back held places only, with a reason', async () => {
    await openArrivals();
    fireEvent.click(screen.getByLabelText('Choose L2, Ana'));
    fireEvent.click(screen.getByRole('button', { name: 'Give back 1 place' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Give back' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Reason'), { target: { value: ' Moved away ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Give back' }));
    await waitFor(() => expect(posts).toEqual([{ path: '/api/enrollment/arrivals/release', body: { reason: 'Moved away', students: [{ applicationId: 2, version: 2, enrollmentVersion: 1 }] } }]));
    expect(await screen.findByText('1 student gave back a place.')).toBeInTheDocument();
  });

  it('asks for the first-week dates before anyone can be confirmed', async () => {
    approved = { configured: false, version: 0 };
    await openArrivals();
    expect(await screen.findByText(/Set the first-week dates first/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open First-Week Attendance' })).toHaveAttribute('href', '/enrollment/attendance');
    fireEvent.click(screen.getByLabelText('Choose L1, Ana'));
    expect(screen.getByRole('button', { name: 'Confirm students' })).toBeDisabled();
  });
});

describe('Returning students, access and wording', () => {
  it('is open to the registrar and the administrator only', () => {
    for (const role of ['registrar', 'admin']) {
      expect(canAccessPath('/enrollment/re-enrollment', [role])).toBe(true);
      expect(navGroupsFor([role]).find(group => group.label === 'Enrollment').items.map(item => item.label)).toContain('Returning Students');
    }
    for (const role of ['teacher', 'adviser', 'guidance', 'principal', 'cashier_ref', 'student']) expect(canAccessPath('/enrollment/re-enrollment', [role])).toBe(false);
  });

  it('uses class names of its own, because all screens share one stylesheet', () => {
    const sources = Object.fromEntries(readdirSync('src', { recursive: true }).filter(path => /\.(css|jsx)$/.test(path) && !path.startsWith('test')).map(path => [path, readFileSync(`src/${path}`, 'utf8')]));
    const own = /enrollment\/(returning-students\.css|ReturningStudents\.jsx|MoveToNewTerm\.jsx|ConfirmArrivals\.jsx|returningStudentsParts\.jsx)$/;
    const styles = Object.entries(sources).find(([path]) => path.endsWith('returning-students.css'))[1];
    const names = new Set([...styles.matchAll(/\.([a-z][\w-]*)/g)].map(match => match[1]).filter(name => !/^(ui-|is-|enrollment-pagination$|css$)/.test(name)));
    expect(names.size).toBeGreaterThan(10);
    for (const [path, text] of Object.entries(sources)) {
      if (own.test(path)) continue;
      expect([...names].filter(name => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text)), path).toEqual([]);
    }
  });

  it('never uses a middle dot', async () => {
    const { container } = await preview();
    expect(container.textContent).not.toContain('\u00B7');
    fireEvent.click(screen.getByRole('tab', { name: 'Confirm arrivals' }));
    set('Term', '12');
    await screen.findByRole('table', { name: 'Students to confirm' });
    expect(container.textContent).not.toContain('\u00B7');
  });
});
