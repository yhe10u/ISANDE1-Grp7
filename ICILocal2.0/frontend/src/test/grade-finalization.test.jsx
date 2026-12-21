import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GradeFinalization from '../academic/GradeFinalization.jsx';
import { toScope } from '../academic/gradeFinalizationApi.js';
import { pages } from '../routes/routeConfig.js';
import * as api from '../academic/gradeFinalizationApi.js';

vi.mock('../academic/gradeFinalizationApi.js', async importOriginal => ({
  ...(await importOriginal()),
  listGradingScopes: vi.fn(), getGradingScope: vi.fn(), updateGradingDeadline: vi.fn(), lockScope: vi.fn(), finalizeScope: vi.fn(),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });
HTMLDialogElement.prototype.showModal ??= function showModal() { this.open = true; };
HTMLDialogElement.prototype.close ??= function close() { this.open = false; };

const years = new Map([[7, '2026–2027']]);
const window = { sectionId: 3, gradingPeriodId: 5, termId: 7, section: '11-STEM-A', gradeLevel: 'Grade 11', period: 'Q1', deadline: '2026-12-01T09:00:00Z', lockedAt: null, lockedByName: null, finalizedAt: null, finalizedByName: null, reason: null, version: 0, status: 'open' };
const classes = [
  { classId: 1, subject: 'Mathematics', teacher: 'Michael Reyes', students: 20, submitted: 20, finalized: 0, unresolvedInc: 0 },
  { classId: 2, subject: 'Physics', teacher: 'Angela Lim', students: 20, submitted: 10, finalized: 0, unresolvedInc: 1 },
];
const scope = toScope(window, years, classes);
const allSubmitted = toScope(window, years, classes.map(item => ({ ...item, submitted: item.students })));

function renderPage(selected = scope) {
  api.listGradingScopes.mockResolvedValue({ items: [selected] });
  api.getGradingScope.mockResolvedValue(selected);
  return render(<GradeFinalization />);
}

describe('Grade Finalization adapter', () => {
  it('keeps the route Registrar-only', () => {
    expect(pages.find(page => page.path === '/academic/finalize-grades').allowedRoles).toEqual(['registrar']);
  });

  it('maps a grading window and its classes onto the screen model', () => {
    expect(scope).toMatchObject({ id: '3:5', academicYear: '2026–2027', gradingPeriod: 'Q1', section: '11-STEM-A', version: 0, lockedAt: null });
    expect(scope.offerings.map(item => [item.subject, item.teacher, item.submissionStatus, item.submittedRecords, item.totalRecords, item.unresolvedInc]))
      .toEqual([['Mathematics', 'Michael Reyes', 'Submitted', 20, 20, 0], ['Physics', 'Angela Lim', 'In progress', 10, 20, 1]]);
  });

  it('treats finalized grades as submitted and reports lock reasons from server state', () => {
    const finalized = toScope({ ...window, status: 'finalized', lockedAt: '2026-11-01T01:00:00Z', lockedByName: 'R. Santos', finalizedAt: '2026-11-02T01:00:00Z', finalizedByName: 'R. Santos', reason: 'Reviewed', version: 2 }, years, [{ ...classes[0], submitted: 0, finalized: 20 }]);
    expect(finalized.offerings[0]).toMatchObject({ submittedRecords: 20, submissionStatus: 'Submitted' });
    expect(finalized).toMatchObject({ lockReason: 'finalized', lockedBy: 'R. Santos' });
    expect(finalized.history.map(item => item.action)).toEqual(['Section manually locked', 'Grades finalized']);
    const byDeadline = toScope({ ...window, status: 'locked', deadline: '2026-01-01T00:00:00Z' }, years, []);
    expect(byDeadline).toMatchObject({ lockReason: 'deadline', lockedBy: 'System' });
    expect(byDeadline.lockedAt).toBeTruthy();
  });
});

describe('Grade Finalization screen (live API)', () => {
  it('shows the scope and submission rows without a mock-data banner', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Grade Finalization' })).toBeInTheDocument();
    expect(screen.queryByText(/MOCK DATA/i)).not.toBeInTheDocument();
    expect(screen.getByText('Mathematics')).toBeInTheDocument();
    expect(screen.getByText('10 / 20')).toBeInTheDocument();
    expect(screen.getByText(/warnings only and do not prevent a manual lock/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock Section Now' })).toBeInTheDocument();
  });

  it('only allows finalization once every subject is fully submitted', async () => {
    renderPage();
    await screen.findByText('Mathematics');
    expect(screen.getByRole('button', { name: 'Finalize Grades' })).toBeDisabled();
    cleanup();
    renderPage(allSubmitted);
    await screen.findByText('Mathematics');
    expect(screen.getByRole('button', { name: 'Finalize Grades' })).toBeEnabled();
  });

  it('requires a reason and sends the current version when locking', async () => {
    renderPage();
    await screen.findByText('Mathematics');
    fireEvent.click(screen.getByRole('button', { name: 'Lock Section Now' }));
    const dialog = screen.getByRole('dialog', { name: 'Lock this scope?' });
    expect(dialog).toHaveTextContent('2026–2027 / Q1 / Grade 11 / 11-STEM-A');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason \(recorded/), { target: { value: 'Registrar review done' } });
    api.lockScope.mockResolvedValue({ ...scope, version: 1, status: 'locked', lockedAt: '2026-11-18T10:00:00Z', lockedBy: 'R. Santos', lockReason: 'manual' });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.lockScope).toHaveBeenCalledWith('3:5', 0, 'Registrar review done'));
    expect(await screen.findByText(/Section locked\./)).toBeInTheDocument();
  });

  it('finalizes with a reason and surfaces server conflicts', async () => {
    renderPage(allSubmitted);
    await screen.findByText('Mathematics');
    fireEvent.click(screen.getByRole('button', { name: 'Finalize Grades' }));
    fireEvent.change(screen.getByLabelText(/Reason \(recorded/), { target: { value: 'All classes submitted' } });
    api.finalizeScope.mockRejectedValue(new Error('Grading controls changed. Reload before saving.'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.finalizeScope).toHaveBeenCalledWith('3:5', 0, 'All classes submitted'));
    expect(await screen.findByText(/Grading controls changed/)).toBeInTheDocument();
  });

  it('saves an edited deadline with a reason and the scope version', async () => {
    const updated = { ...scope, version: 1, deadline: '2026-12-02T09:30:00.000Z' };
    api.updateGradingDeadline.mockResolvedValue(updated);
    renderPage();
    fireEvent.change(await screen.findByLabelText('Deadline date and time'), { target: { value: '2026-12-02T09:30' } });
    expect(screen.getByRole('button', { name: 'Save deadline' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason for this deadline'), { target: { value: 'Approved extension' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save deadline' }));
    await waitFor(() => expect(api.updateGradingDeadline).toHaveBeenCalledWith('3:5', new Date('2026-12-02T09:30').toISOString(), 0, 'Approved extension'));
    expect(await screen.findByText('Submission deadline saved.')).toBeInTheDocument();
  });

  it('offers no edits or lock actions once finalized', async () => {
    renderPage(toScope({ ...window, status: 'finalized', lockedAt: '2026-11-01T01:00:00Z', finalizedAt: '2026-11-02T01:00:00Z', finalizedByName: 'R. Santos', version: 2 }, years, classes));
    expect(await screen.findByLabelText('Deadline date and time')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Lock Section Now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finalize Grades' })).not.toBeInTheDocument();
  });
});
