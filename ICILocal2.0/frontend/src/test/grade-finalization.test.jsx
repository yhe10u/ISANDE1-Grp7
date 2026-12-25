import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import GradeFinalization from '../academic/GradeFinalization.jsx';
import { pages } from '../routes/routeConfig.js';
import * as api from '../academic/gradeFinalizationApi.js';

vi.mock('../auth/AuthContext.jsx', () => ({ useAuth: () => ({ user: { fullName: 'R. Santos' } }) }));
vi.mock('../academic/gradeFinalizationApi.js', async importOriginal => ({
  ...(await importOriginal()),
  listGradingScopes: vi.fn(),
  getGradingScope: vi.fn(),
  updateGradingDeadline: vi.fn(),
  approveSubjectOffering: vi.fn(),
  lockGradingSubmissions: vi.fn(),
  reopenGradingSubmissions: vi.fn(),
  returnSubjectGrades: vi.fn(),
  finalizeGradingScope: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function close() {
  this.open = false;
};

const partialScope = {
  id: 'scope-1',
  version: 3,
  term: 'First term',
  academicYear: '2026–2027',
  gradingPeriod: 'Quarter 1',
  gradeLevel: 'Grade 11',
  section: '11-STEM-A',
  deadline: '2026-12-01T09:00:00.000Z',
  lockedAt: null,
  lockedBy: null,
  lockReason: null,
  finalizedAt: null,
  finalizedBy: null,
  history: [],
  offerings: [
    {
      id: 'a',
      subject: 'Mathematics',
      teacher: 'Michael Reyes',
      submittedRecords: 20,
      totalRecords: 20,
      unresolvedInc: 0,
      approved: true,
      readinessState: 'Approved',
    },
    {
      id: 'b',
      subject: 'Oral Communication',
      teacher: 'Angela Lim',
      submittedRecords: 20,
      totalRecords: 20,
      unresolvedInc: 1,
      approved: false,
      readinessState: 'Needs approval',
    },
    {
      id: 'c',
      subject: 'Physics',
      teacher: 'Carlo Bautista',
      submittedRecords: 10,
      totalRecords: 20,
      unresolvedInc: 0,
      approved: false,
      readinessState: 'Waiting on teacher',
    },
  ],
};

const readyScope = {
  ...partialScope,
  offerings: [
    {
      id: 'a',
      subject: 'Mathematics',
      teacher: 'Michael Reyes',
      submittedRecords: 20,
      totalRecords: 20,
      unresolvedInc: 0,
      approved: true,
      readinessState: 'Approved',
    },
    {
      id: 'b',
      subject: 'Oral Communication',
      teacher: 'Angela Lim',
      submittedRecords: 20,
      totalRecords: 20,
      unresolvedInc: 0,
      approved: true,
      readinessState: 'Approved',
    },
  ],
};

function renderPage(selectedScope = partialScope) {
  api.listGradingScopes.mockResolvedValue({ items: [selectedScope] });
  api.getGradingScope.mockResolvedValue(selectedScope);
  return render(<GradeFinalization />);
}

describe('Grade Finalization revamp (ICI2-102)', () => {
  it('keeps the route Registrar-only', () => {
    expect(pages.find(page => page.path === '/academic/finalize-grades').allowedRoles).toEqual(['registrar']);
  });

  it('returns a subject to its teacher with a reason, and keeps the reason when refused', async () => {
    const offerings = partialScope.offerings.map(item => ({ ...item, canReturn: item.id === 'b' }));
    renderPage({ ...partialScope, offerings });
    fireEvent.click(await screen.findByRole('button', { name: 'Return Oral Communication to the teacher' }));
    expect(screen.queryByRole('button', { name: 'Return Physics to the teacher' })).not.toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Return grades to the teacher?' });
    const confirm = within(dialog).getByRole('button', { name: 'Return grades' });
    expect(confirm).toBeDisabled();
    const reason = within(dialog).getByRole('textbox');
    fireEvent.change(reason, { target: { value: ' Two grades are switched ' } });
    api.returnSubjectGrades.mockRejectedValueOnce(Object.assign(new Error('Grading status changed. Refresh and try again.'), { status: 409 }));
    fireEvent.click(confirm);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Refresh and try again');
    api.getGradingScope.mockResolvedValue({ ...partialScope, version: 4, offerings });
    api.returnSubjectGrades.mockRejectedValueOnce(Object.assign(new Error('Grading controls changed.'), { status: 409 }));
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('check the subject again'));
    expect(api.returnSubjectGrades).toHaveBeenLastCalledWith('scope-1', 'b', 'Two grades are switched', 3);
    expect(reason).toHaveValue(' Two grades are switched ');
    await waitFor(() => expect(confirm).toBeEnabled());
    api.returnSubjectGrades.mockResolvedValue({ ...partialScope, offerings: offerings.map(item => item.id === 'b' ? { ...item, readinessState: 'Returned to teacher', canReturn: false } : item) });
    fireEvent.click(confirm);
    expect(await screen.findByText('Returned to teacher')).toBeInTheDocument();
    expect(api.returnSubjectGrades).toHaveBeenLastCalledWith('scope-1', 'b', 'Two grades are switched', 4);
    expect(screen.getByText('Oral Communication grades returned to Angela Lim, who was notified.')).toBeInTheDocument();
  });

  it('reads a returned class as returned until the teacher submits again', () => {
    expect(api.deriveReadinessState({ totalRecords: 2, submittedRecords: 0, returned: true })).toBe('Returned to teacher');
    expect(api.deriveReadinessState({ totalRecords: 2, submittedRecords: 2, returned: false })).toBe('Needs approval');
  });

  it('renders the scope bar, summary tiles, and readiness-by-subject states', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Grade Finalization' })).toBeInTheDocument();

    expect(screen.getByText('Open')).toBeInTheDocument();

    // Summary tiles
    const summary = screen.getByLabelText('Finalization summary');
    expect(within(summary).getByText('Subjects approved')).toBeInTheDocument();
    expect(within(summary).getByText('1 / 3')).toBeInTheDocument();
    expect(within(summary).getByText('Submitted grades')).toBeInTheDocument();
    expect(within(summary).getByText('50 / 60')).toBeInTheDocument();
    expect(within(summary).getByText('Blocking finalization')).toBeInTheDocument();

    // Readiness by subject table
    expect(screen.getByRole('heading', { name: 'Readiness by subject' })).toBeInTheDocument();
    expect(screen.getByText('Approved')).toBeInTheDocument();
    expect(screen.getByText('Needs approval')).toBeInTheDocument();
    expect(screen.getByText('Waiting on teacher')).toBeInTheDocument();

    // Three numbered step cards
    expect(screen.getByRole('heading', { name: 'Deadline' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Lock submissions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Finalize' })).toBeInTheDocument();
  });

  it('disables Finalize while any subject is unapproved and reports how many remain', async () => {
    renderPage(partialScope);
    await screen.findByText('Mathematics');

    const finalizeButton = screen.getByRole('button', { name: 'Finalize grades' });
    expect(finalizeButton).toBeDisabled();
    expect(screen.getByText(/2 subjects remaining before finalization/i)).toBeInTheDocument();
  });

  it('uses confirm dialog for locking and requires a reason in the confirm dialog when reopening', async () => {
    const locked = {
      ...partialScope,
      lockedAt: '2026-11-18T10:00:00.000Z',
      lockedBy: 'R. Santos',
      lockReason: 'manual',
    };
    api.lockGradingSubmissions.mockResolvedValue(locked);
    api.reopenGradingSubmissions.mockResolvedValue(partialScope);

    renderPage(partialScope);
    await screen.findByText('Mathematics');

    // Step 2: Lock submissions via confirm dialog
    fireEvent.click(screen.getByRole('button', { name: 'Lock submissions' }));
    const lockDialog = screen.getByRole('dialog', { name: 'Lock grade submissions?' });
    expect(lockDialog).toHaveTextContent('2026–2027 / Quarter 1 / Grade 11 / 11-STEM-A');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm lock' }));
    await waitFor(() => expect(api.lockGradingSubmissions).toHaveBeenCalledWith(partialScope.id, 3));

    // Reopen requires a non-blank reason
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen submissions' }));
    expect(screen.getByRole('dialog', { name: 'Reopen grade submissions?' })).toBeInTheDocument();
    const confirmReopen = screen.getByRole('button', { name: 'Confirm reopen' });
    expect(confirmReopen).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Reason for reopening'), {
      target: { value: 'Physics teacher requested late grade correction' },
    });
    expect(confirmReopen).not.toBeDisabled();
    fireEvent.click(confirmReopen);

    await waitFor(() =>
      expect(api.reopenGradingSubmissions).toHaveBeenCalledWith(
        partialScope.id,
        'Physics teacher requested late grade correction',
        3
      )
    );
  });

  it('enables Finalize once every subject is approved and uses a confirm dialog', async () => {
    const finalized = {
      ...readyScope,
      lockedAt: '2026-11-18T10:00:00.000Z',
      lockedBy: 'R. Santos',
      lockReason: 'manual',
      finalizedAt: '2026-11-18T10:00:00.000Z',
      finalizedBy: 'R. Santos',
    };
    api.finalizeGradingScope.mockResolvedValue(finalized);

    renderPage(readyScope);
    await screen.findByText('Mathematics');

    const finalizeButton = screen.getByRole('button', { name: 'Finalize grades' });
    expect(finalizeButton).not.toBeDisabled();

    fireEvent.click(finalizeButton);
    const dialog = screen.getByRole('dialog', { name: 'Finalize section grades?' });
    expect(dialog).toHaveTextContent('2026–2027 / Quarter 1 / Grade 11 / 11-STEM-A');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm finalize' }));

    await waitFor(() => expect(api.finalizeGradingScope).toHaveBeenCalledWith(readyScope.id, 3));
    expect(await screen.findByText('Grades finalized and locked for this section and grading period.')).toBeInTheDocument();
  });

  it('saves an edited deadline through the adapter', async () => {
    const updated = {
      ...partialScope,
      deadline: '2026-12-02T09:30:00.000Z',
      history: [{ id: 'h-1', action: 'Submission deadline updated', actor: 'R. Santos', occurredAt: '2026-11-18T10:00:00.000Z' }],
    };
    api.updateGradingDeadline.mockResolvedValue(updated);
    renderPage();

    const deadline = await screen.findByLabelText('Deadline date and time');
    fireEvent.change(deadline, { target: { value: '2026-12-02T09:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save deadline' }));

    await waitFor(() =>
      expect(api.updateGradingDeadline).toHaveBeenCalledWith(
        partialScope.id,
        new Date('2026-12-02T09:30').toISOString(),
        3
      )
    );
    expect(await screen.findByText('Submission deadline saved.')).toBeInTheDocument();
  });

});
