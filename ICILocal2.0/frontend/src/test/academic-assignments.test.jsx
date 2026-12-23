import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AcademicAssignments from '../academic/AcademicAssignments.jsx';
import { pages } from '../routes/routeConfig.js';

const catalog = {
  years: [{ id: 1, label: '2026-2027' }],
  terms: [{ id: 2, academic_year_id: 1, name: 'First Term', code: 'T1' }],
  campuses: [{ id: 3, name: 'Iligan Campus' }],
};

const assignments = {
  academicYear: '2026-2027',
  term: 'First Term',
  sections: [{ id: 10, name: 'STEM 11-A', gradeLevel: 'Grade 11', room: 'Room 1', capacity: 40, adviserId: 20, adviser: 'Ana Adviser', version: 4 }],
  classes: [{ classId: 30, sectionId: 10, section: 'STEM 11-A', subjectId: 40, subjectCode: 'MATH', subject: 'Mathematics', teacherId: 50, teacher: 'Tom Teacher', version: 6 }],
  teachers: [{ id: 50, name: 'Tom Teacher' }, { id: 51, name: 'New Teacher' }],
  advisers: [{ id: 20, name: 'Ana Adviser' }, { id: 21, name: 'New Adviser' }],
  subjects: [{ id: 40, code: 'MATH', name: 'Mathematics', units: 3 }],
};

const mocks = vi.hoisted(() => ({
  loadAssignmentCatalog: vi.fn(),
  loadAssignments: vi.fn(),
  createClassOffering: vi.fn(),
  assignTeacher: vi.fn(),
  assignAdviser: vi.fn(),
  loadClassRoster: vi.fn(),
  searchClassCandidates: vi.fn(),
  syncClassMembers: vi.fn(),
  addClassMember: vi.fn(),
  removeClassMember: vi.fn(),
}));
HTMLDialogElement.prototype.showModal ??= function showModal() { this.open = true; };
HTMLDialogElement.prototype.close ??= function close() { this.open = false; };

vi.mock('../academic/assignmentApi.js', () => mocks);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage() {
  mocks.loadAssignmentCatalog.mockResolvedValue(catalog);
  mocks.loadAssignments.mockResolvedValue(assignments);
  return render(<AcademicAssignments />);
}

describe('Academic Assignments', () => {
  it('is registered for Registrar users only', () => {
    expect(pages.find(page => page.path === '/academic/assignments').allowedRoles).toEqual(['registrar']);
  });

  it('renders context, sections, class offerings, staff, and subjects', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Teacher & Adviser Assignments' })).toBeInTheDocument();
    expect((await screen.findAllByText('STEM 11-A')).length).toBeGreaterThan(0);
    expect(screen.getByText('MATH')).toBeInTheDocument();
    expect(screen.getByText('Mathematics')).toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: 'New Teacher' })).toHaveLength(2);
    expect(screen.getByRole('option', { name: 'New Adviser' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /MATH — Mathematics/ })).toBeInTheDocument();
  });

  it('sends exact create and assignment payloads including versions', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Class offerings' });
    mocks.createClassOffering.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Create offering' }));
    await waitFor(() => expect(mocks.createClassOffering).toHaveBeenCalledWith({
      academicYearId: 1, termId: 2, sectionId: 10, subjectId: 40, teacherId: 50,
    }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Subject Teacher for STEM 11-A MATH' }), { target: { value: '51' } });
    mocks.assignTeacher.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Save teacher' }));
    await waitFor(() => expect(mocks.assignTeacher).toHaveBeenCalledWith(30, {
      academicYearId: 1, termId: 2, teacherId: 51, version: 6,
    }));

    fireEvent.change(screen.getByRole('combobox', { name: 'Teacher Adviser for STEM 11-A' }), { target: { value: '21' } });
    mocks.assignAdviser.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Save adviser' }));
    await waitFor(() => expect(mocks.assignAdviser).toHaveBeenCalledWith(10, {
      academicYearId: 1, termId: 2, adviserId: 21, version: 4,
    }));
  });

  it('shows loading, empty, and conflict states', async () => {
    let resolveCatalog;
    mocks.loadAssignmentCatalog.mockReturnValue(new Promise(resolve => { resolveCatalog = resolve; }));
    render(<AcademicAssignments />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading academic context');
    resolveCatalog(catalog);
    mocks.loadAssignments.mockResolvedValue({ ...assignments, sections: [], classes: [] });
    expect(await screen.findByText('No sections found for this academic context.')).toBeInTheDocument();
    expect(screen.getByText('No class offerings found for this academic context.')).toBeInTheDocument();
  });

  it('reports stale-version conflicts without hiding the page', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Class offerings' });
    mocks.assignTeacher.mockRejectedValueOnce(Object.assign(new Error('conflict'), { status: 409 }));
    fireEvent.click(screen.getByRole('button', { name: 'Save teacher' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed by another user');
    expect(screen.getByRole('heading', { name: 'Class offerings' })).toBeInTheDocument();
  });
});

describe('Class rosters', () => {
  const member = (enrollmentId, name, extra = {}) => ({ enrollmentId, name, studentNumber: `2026-${enrollmentId}`, enrollmentStatus: 'Enrolled', section: 'STEM 11-A', homeSection: true, draftGrades: 0, lockedGrades: 0, ...extra });
  const roster = (extra = {}) => ({ class: {}, finalized: false, members: [member(1, 'Ana Santos')], missing: [], removed: [], ...extra });
  const filters = { academicYearId: '1', termId: '2', campusId: '3' };
  const late = {
    ...assignments,
    sections: [{ ...assignments.sections[0], missingStudents: 2 }],
    classes: [
      { ...assignments.classes[0], memberCount: 1, missingCount: 2 },
      { ...assignments.classes[0], classId: 31, subjectId: 41, subjectCode: 'SCI', subject: 'Science', memberCount: 1, missingCount: 1 },
      { ...assignments.classes[0], classId: 32, subjectId: 42, subjectCode: 'ENG', subject: 'English', memberCount: 3, missingCount: 0 },
    ],
  };

  async function openRoster(value) {
    mocks.loadAssignmentCatalog.mockResolvedValue(catalog);
    mocks.loadAssignments.mockResolvedValue(late);
    mocks.loadClassRoster.mockResolvedValue(value);
    render(<AcademicAssignments />);
    fireEvent.click(await screen.findByRole('button', { name: '1 student, open roster for STEM 11-A MATH' }));
    const drawer = await screen.findByRole('dialog', { name: 'Roster: STEM 11-A MATH' });
    await within(drawer).findByRole('heading', { name: 'On the roster' });
    return drawer;
  }

  it('flags late students on the section and on each class', async () => {
    mocks.loadAssignmentCatalog.mockResolvedValue(catalog);
    mocks.loadAssignments.mockResolvedValue(late);
    render(<AcademicAssignments />);
    expect(await screen.findByText('2 students not on every roster')).toBeInTheDocument();
    expect(screen.getByText('2 missing')).toBeInTheDocument();
    expect(screen.getByText('1 missing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3 students, open roster for STEM 11-A ENG' })).toHaveTextContent('3 students');
  });

  it('adds late students to every class of the section that lacks them, after confirmation', async () => {
    mocks.loadAssignmentCatalog.mockResolvedValue(catalog);
    mocks.loadAssignments.mockResolvedValue(late);
    mocks.syncClassMembers.mockResolvedValue({ addedMembers: 1 });
    render(<AcademicAssignments />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add late students to the STEM 11-A rosters' }));
    expect(mocks.syncClassMembers).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Add late students to the STEM 11-A rosters?' });
    expect(dialog).toHaveTextContent('cannot change section');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add to rosters' }));
    expect(await screen.findByText('STEM 11-A: 2 class rosters updated.')).toBeInTheDocument();
    expect(mocks.syncClassMembers.mock.calls).toEqual([[30, filters], [31, filters]]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('STEM 11-A: 2 class rosters updated.').parentElement).toHaveFocus());
  });

  it('says what was saved when a later class fails', async () => {
    mocks.loadAssignmentCatalog.mockResolvedValue(catalog);
    mocks.loadAssignments.mockResolvedValue(late);
    mocks.syncClassMembers.mockResolvedValueOnce({ addedMembers: 2 }).mockRejectedValueOnce(new Error('The service is unavailable.'));
    render(<AcademicAssignments />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add late students to the STEM 11-A rosters' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add to rosters' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The service is unavailable.');
    expect(screen.getByText('STEM 11-A: 1 class roster updated.')).toBeInTheDocument();
  });

  it('adds missing students from the roster and refreshes the list when it closes', async () => {
    const drawer = await openRoster(roster({ missing: [member(2, 'Late One'), member(3, 'Late Two')] }));
    mocks.syncClassMembers.mockResolvedValue({ addedMembers: 2 });
    mocks.loadClassRoster.mockResolvedValue(roster({ members: [member(1, 'Ana Santos'), member(2, 'Late One'), member(3, 'Late Two')] }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add 2 students' }));
    expect(await within(drawer).findByText('2 students added to STEM 11-A MATH.')).toBeInTheDocument();
    expect(mocks.syncClassMembers).toHaveBeenCalledWith(30, filters);
    expect(within(drawer).queryByText('Not on this roster yet')).not.toBeInTheDocument();
    expect(mocks.loadAssignments).toHaveBeenCalledTimes(1);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(mocks.loadAssignments).toHaveBeenCalledTimes(2));
  });

  it('removes a student, deleting drafts only when the dialog said so', async () => {
    const drawer = await openRoster(roster({ members: [member(1, 'Ana Santos'), member(2, 'Ben Cruz', { draftGrades: 1 }), member(3, 'Cy Lim', { lockedGrades: 1 })] }));
    expect(within(drawer).queryByRole('button', { name: 'Remove Cy Lim' })).not.toBeInTheDocument();
    expect(within(drawer).getByText('Has submitted grades')).toBeInTheDocument();
    mocks.removeClassMember.mockResolvedValue({});

    fireEvent.click(within(drawer).getByRole('button', { name: 'Remove Ana Santos' }));
    let dialog = screen.getByRole('dialog', { name: 'Remove Ana Santos from STEM 11-A MATH?' });
    expect(dialog).not.toHaveTextContent('will be deleted');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove student' }));
    await waitFor(() => expect(mocks.removeClassMember).toHaveBeenLastCalledWith(30, { ...filters, enrollmentId: 1, draftGrades: 0 }));
    expect((await within(drawer).findByText('Ana Santos removed from STEM 11-A MATH.')).parentElement).toHaveFocus();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Remove Ben Cruz' }));
    dialog = screen.getByRole('dialog', { name: 'Remove Ben Cruz from STEM 11-A MATH?' });
    expect(dialog).toHaveTextContent('1 draft grade will be deleted');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete drafts and remove' }));
    await waitFor(() => expect(mocks.removeClassMember).toHaveBeenLastCalledWith(30, { ...filters, enrollmentId: 2, draftGrades: 1 }));
  });

  it('reloads and explains when drafts appeared after the roster was opened', async () => {
    const drawer = await openRoster(roster());
    mocks.removeClassMember.mockRejectedValue(Object.assign(new Error('This student has 1 draft grade(s) in this class. Pass discardDrafts=true to delete the drafts.'), { status: 409 }));
    mocks.loadClassRoster.mockResolvedValue(roster({ members: [member(1, 'Ana Santos', { draftGrades: 1 })] }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Remove Ana Santos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove student' }));
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('The teacher changed the draft grades');
    fireEvent.click(within(drawer).getByRole('button', { name: 'Remove Ana Santos' }));
    expect(screen.getByRole('button', { name: 'Delete drafts and remove' })).toBeInTheDocument();
  });

  it('puts a removed student back and adds one found by search', async () => {
    const drawer = await openRoster(roster({ removed: [member(4, 'Dee Go')] }));
    mocks.addClassMember.mockResolvedValue({});
    fireEvent.click(within(drawer).getByRole('button', { name: 'Put back Dee Go' }));
    await waitFor(() => expect(mocks.addClassMember).toHaveBeenLastCalledWith(30, { ...filters, enrollmentId: 4 }));
    await within(drawer).findByText('Dee Go added to STEM 11-A MATH.');

    mocks.searchClassCandidates.mockResolvedValue({ items: [{ enrollmentId: 9, name: 'Eve Tan', studentNumber: '2026-9', section: 'STEM 11-B' }], more: false });
    fireEvent.change(within(drawer).getByRole('searchbox'), { target: { value: 'eve' } });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Add Eve Tan from search' }));
    await waitFor(() => expect(mocks.addClassMember).toHaveBeenLastCalledWith(30, { ...filters, enrollmentId: 9 }));
    expect(mocks.searchClassCandidates.mock.calls[0]).toEqual([30, expect.objectContaining({ ...filters, search: 'eve' })]);
  });

  it('allows only late additions once the section has finalized grades', async () => {
    const drawer = await openRoster(roster({ finalized: true, missing: [member(2, 'Late One')], removed: [member(4, 'Dee Go')] }));
    expect(within(drawer).getByRole('button', { name: 'Add 1 student' })).toBeEnabled();
    expect(within(drawer).getByRole('button', { name: 'Remove Ana Santos' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: 'Put back Dee Go' })).toBeDisabled();
    expect(within(drawer).queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('keeps unsaved teacher choices, the tables and focus when a changed roster closes', async () => {
    const drawer = await openRoster(roster({ missing: [member(2, 'Late One')] }));
    fireEvent.change(screen.getByLabelText('Subject Teacher for STEM 11-A SCI', { selector: 'select' }), { target: { value: '51' } });
    mocks.syncClassMembers.mockResolvedValue({ addedMembers: 1 });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add 1 student' }));
    await within(drawer).findByText('1 student added to STEM 11-A MATH.');
    const table = screen.getByLabelText('Subject Teacher for STEM 11-A SCI', { selector: 'select' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(mocks.loadAssignments).toHaveBeenCalledTimes(2));
    expect(table).toBeInTheDocument();
    expect(table).toHaveValue('51');
  });

  it('reports a change that finishes after the drawer was closed', async () => {
    const drawer = await openRoster(roster({ missing: [member(2, 'Late One')] }));
    let finish;
    mocks.syncClassMembers.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add 1 student' }));
    fireEvent(drawer, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    finish({ addedMembers: 1 });
    expect(await screen.findByText('1 student added to STEM 11-A MATH.')).toBeInTheDocument();
    await waitFor(() => expect(mocks.loadAssignments).toHaveBeenCalledTimes(2));
  });

  it('marks a missing student as not taking the class, and warns when that is final', async () => {
    const drawer = await openRoster(roster({ finalized: true, missing: [member(2, 'Late One')] }));
    mocks.removeClassMember.mockResolvedValue({});
    fireEvent.click(within(drawer).getByRole('button', { name: 'Not taking: Late One' }));
    const dialog = screen.getByRole('dialog', { name: 'Mark Late One as not taking STEM 11-A MATH?' });
    expect(dialog).toHaveTextContent('you cannot put the student back here afterwards');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark as not taking' }));
    expect(await within(drawer).findByText('Late One marked as not taking STEM 11-A MATH.')).toBeInTheDocument();
    expect(mocks.removeClassMember).toHaveBeenCalledWith(30, { ...filters, enrollmentId: 2, draftGrades: 0 });
  });

  it('never shows an answer that belongs to an earlier search, and explains students without a section', async () => {
    const drawer = await openRoster(roster());
    const box = within(drawer).getByRole('searchbox');
    mocks.searchClassCandidates.mockResolvedValueOnce({ items: [], more: false });
    fireEvent.change(box, { target: { value: 'reyez' } });
    expect(within(drawer).getByText('Searching…')).toBeInTheDocument();
    expect(await within(drawer).findByText('No other active student matches.')).toBeInTheDocument();
    mocks.searchClassCandidates.mockRejectedValueOnce(new Error('The service is unavailable.'));
    fireEvent.change(box, { target: { value: 'reye' } });
    expect(within(drawer).queryByText('No other active student matches.')).not.toBeInTheDocument();
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('The service is unavailable.');
    mocks.searchClassCandidates.mockResolvedValueOnce({ items: [{ enrollmentId: 9, name: 'Eve Reyes', studentNumber: '2026-9', section: null }], more: false });
    fireEvent.change(box, { target: { value: 'reyes' } });
    expect(await within(drawer).findByText(/No section yet/)).toBeInTheDocument();
    expect(within(drawer).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: /Add Eve Reyes/ })).not.toBeInTheDocument();
  });

  it('opens on the term and campus named in the link', async () => {
    window.history.replaceState({}, '', '/academic/assignments?termId=8&campusId=4');
    mocks.loadAssignmentCatalog.mockResolvedValue({
      years: [...catalog.years, { id: 7, label: '2025-2026' }], terms: [...catalog.terms, { id: 8, academic_year_id: 7, name: 'Old Term', code: 'T1' }], campuses: [...catalog.campuses, { id: 4, name: 'Bugo' }],
    });
    mocks.loadAssignments.mockResolvedValue(late);
    render(<AcademicAssignments />);
    await waitFor(() => expect(mocks.loadAssignments).toHaveBeenCalledWith({ academicYearId: '7', termId: '8', campusId: '4' }));
    window.history.replaceState({}, '', '/');
  });
});
