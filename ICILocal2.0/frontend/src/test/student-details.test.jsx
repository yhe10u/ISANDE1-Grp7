import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AcademicHistory from '../academic/AcademicHistory.jsx';
import { apiRequest } from '../api.js';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));

const record = {
  id: 1, version: 3, active: true, first_name: 'Ana', middle_name: null, last_name: 'Santos', suffix: null, birth_date: '2009-01-01', sex: 'Female', lrn: '123456789012',
  phone: '09171234567', email: 'ana@example.invalid', address: { street: 'Purok 1', barangay: 'Tibanga', city: 'Iligan', province: 'Lanao del Norte' },
  previous_school_name: 'Test High School', previous_school_id: null, previous_school_address: null,
  guardians: [
    { id: 8, full_name: 'Maria Santos', relationship: 'mother', phone: '09180000001', address: 'Purok 1', is_primary: true },
    { id: 9, full_name: 'Jose Santos', relationship: 'father', phone: '09180000002', address: null, is_primary: false },
  ],
};
let standing, student, access, changes, save, listed, scrolled;

function show(url = '/academic/registrar-records?studentId=1&tab=details') {
  return render(<MemoryRouter initialEntries={[url]}><AcademicHistory /></MemoryRouter>);
}
const edit = async () => { fireEvent.click(await screen.findByRole('button', { name: 'Edit details' })); return screen.findByRole('form', { name: 'Edit student details' }); };
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const phone = () => within(screen.getByRole('region', { name: 'Contact' })).getByLabelText('Phone');
const saveButton = () => screen.getByRole('button', { name: 'Save changes' });
const saves = () => apiRequest.mock.calls.filter(([, options]) => options?.method === 'PUT').map(([, options]) => JSON.parse(options.body));
const conflict = message => Object.assign(new Error(message), { status: 409 });

beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = function () { scrolled.push(this); };
  student = record; access = 'edit'; changes = { items: [], documentsWithOldDetails: [] };
  listed = [{ id: 1, first_name: 'Ana', last_name: 'Santos', student_number: '2026-0001', active: true }, { id: 2, first_name: 'Ben', last_name: 'Cruz', student_number: '2026-0002', active: true }];
  save = input => ({ student: { ...student, version: student.version + 1, first_name: input.firstName, suffix: input.suffix, phone: input.phone }, similarStudents: [], similarElsewhere: 0 });
  apiRequest.mockImplementation(async (path, options) => {
    if (options?.method === 'PUT' && path === '/api/students/1/details') {
      const result = await save(JSON.parse(options.body));
      student = result.student;
      listed = [{ ...listed[0], first_name: student.first_name }, listed[1]];
      return result;
    }
    if (path.startsWith('/api/academic/history/students?')) return { items: listed, total: 2 };
    if (path.startsWith('/api/academic/history/students/')) return { student: { id: Number(path.at(-1)), name: path.endsWith('/2') ? 'Ben Cruz' : `${student.first_name} Santos`, studentNumber: '2026-0001', active: true, campus: 'Iligan Main', detailsAccess: access }, terms: [], sectionChanges: [], credentials: null };
    if (options?.method === 'POST') { student = standing(path.endsWith('/restore')); return student; }
    if (path === '/api/students/1') return student;
    if (path === '/api/students/1/changes') return changes;
    if (path.startsWith('/api/students/2')) return path.endsWith('changes') ? changes : { ...record, id: 2, first_name: 'Ben' };
    throw new Error(`Unexpected request ${path}`);
  });
});
afterEach(() => { cleanup(); delete Element.prototype.scrollIntoView; vi.clearAllMocks(); });

describe('Student details', () => {
  it('has no Details tab for someone who may not correct records', async () => {
    access = 'none';
    show();
    expect(await screen.findByRole('tab', { name: 'Grades' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Details' })).not.toBeInTheDocument();
    expect(apiRequest.mock.calls.some(([path]) => path.startsWith('/api/students/'))).toBe(false);
  });

  it('says which campus to ask when another campus keeps the record', async () => {
    access = 'home_campus';
    show();
    expect(await screen.findByText("This student's details are kept by Iligan Main. Ask its registrar to make corrections.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument();
  });

  it('shows what is recorded and says what is not', async () => {
    show();
    const identity = await screen.findByRole('region', { name: 'Identity' });
    expect(within(identity).getByText('Suffix').parentElement).toHaveTextContent('Not recorded');
    expect(screen.getByText('Purok 1, Tibanga, Iligan, Lanao del Norte')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Parents and guardians' })).getByText('Maria Santos').parentElement).toHaveTextContent('mother, primary contact, 09180000001');
    expect(document.body.textContent).not.toContain('\u00b7');
  });

  it('archives with a reason, then offers to restore', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Archive student' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive this student?' });
    const confirm = within(dialog).getByRole('button', { name: 'Archive student' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: ' Graduated ' } });
    standing = () => { throw conflict('This student is enrolled in 2026-2027, First Term. Complete a withdrawal first, or archive the record after the term ends.'); };
    fireEvent.click(confirm);
    expect(await within(dialog).findByText(/Complete a withdrawal first/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Reason')).toHaveValue(' Graduated ');
    standing = active => ({ ...record, version: 4, active });
    changes = { items: [{ occurredAt: '2026-12-01T00:00:00Z', actor: 'R. Santos', reason: 'Graduated', fields: [{ field: 'active', from: true, to: false }] }], documentsWithOldDetails: [] };
    fireEvent.click(confirm);
    expect(await screen.findByText('Student archived.')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith('/api/students/1/archive', { method: 'POST', body: JSON.stringify({ version: 3, reason: 'Graduated' }) });
    expect(await screen.findByText(/Active → Archived/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore student' }));
    expect(await screen.findByRole('dialog', { name: 'Restore this student?' })).toBeInTheDocument();
  });

  it('reads the newer record when archiving is refused, so a second try works', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Archive student' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive this student?' });
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: 'Graduated' } });
    standing = () => { student = { ...record, version: 9 }; throw conflict('Record changed.'); };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive student' }));
    expect(await within(dialog).findByText(/Someone else changed this record/)).toBeInTheDocument();
    standing = () => { student = { ...record, version: 10, active: false }; throw conflict('Record changed.'); };
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive student' }));
    expect(await screen.findByText('Someone else already archived this student.')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith('/api/students/1/archive', { method: 'POST', body: JSON.stringify({ version: 9, reason: 'Graduated' }) });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore student' })).toBeInTheDocument();
  });

  it('saves a phone number without a reason and leaves everything else as it was', async () => {
    show();
    await edit();
    expect(saveButton()).toBeDisabled();
    fireEvent.change(phone(), { target: { value: '09190000000' } });
    expect(screen.queryByLabelText(/Reason for this change/)).not.toBeInTheDocument();
    fireEvent.click(saveButton());
    expect(await screen.findByText('Details saved.')).toBeInTheDocument();
    await waitFor(() => expect(scrolled.at(-1)).toHaveTextContent('Details saved.'));
    expect(screen.queryByText(/Accepted documents were kept/)).not.toBeInTheDocument();
    const [sent] = saves();
    expect(sent).toMatchObject({ version: 3, phone: '09190000000', firstName: 'Ana', middleName: null, reason: null, address: { street: 'Purok 1', postalCode: null } });
    expect(sent.guardians).toEqual([
      { fullName: 'Maria Santos', relationship: 'mother', phone: '09180000001', address: 'Purok 1', primaryContact: true },
      { fullName: 'Jose Santos', relationship: 'father', phone: '09180000002', address: null, primaryContact: false },
    ]);
  });

  it('asks for a reason when identity changes, then updates the header and the list', async () => {
    const result = save;
    save = input => ({ ...result(input), similarStudents: [{ id: 5, studentNumber: '2025-0005', name: 'Anna Santos' }], similarElsewhere: 1 });
    show();
    await edit();
    type(/^First name/, 'Anna');
    fireEvent.click(saveButton());
    const reason = screen.getByLabelText(/Reason for this change/);
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).toHaveFocus();
    expect(reason).toHaveAccessibleDescription(/PSA birth certificate.*Give a reason for this change/);
    expect(saves()).toHaveLength(0);
    type(/Reason for this change/, 'Checked the PSA birth certificate');
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Another record looks like the same person: Anna Santos, 2025-0005/)).toBeInTheDocument();
    expect(screen.getByText('A similar record exists at another campus.')).toBeInTheDocument();
    expect(screen.getByText(/Accepted documents were kept/)).toBeInTheDocument();
    expect(saves()[0].reason).toBe('Checked the PSA birth certificate');
    expect(await screen.findByRole('heading', { name: 'Anna Santos' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Anna Santos/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit details' })).toHaveFocus());
  });

  it('checks the same limits as the application form', async () => {
    show();
    await edit();
    type(/^Last name/, ' ');
    type(/^Birth date/, '2999-01-01');
    type('LRN', '123');
    type('Email', 'nope');
    type('Barangay', '');
    fireEvent.click(screen.getByRole('button', { name: 'Add a parent or guardian' }));
    fireEvent.change(document.querySelector('[id$="guardian2Name"]'), { target: { value: 'New Contact' } });
    fireEvent.click(saveButton());
    for (const message of ['Enter the last name.', 'The birth date must be before today.', 'LRN must be exactly 12 digits.', 'Enter a valid email address.', 'Enter the barangay, or leave the whole address blank.', 'Enter the relationship.', 'Give a reason for this change.'])
      expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Last name/)).toHaveFocus();
    expect(saves()).toHaveLength(0);
  });

  it('keeps the primary contact when a blank new one is marked primary by mistake', async () => {
    show();
    await edit();
    fireEvent.change(phone(), { target: { value: '09190000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a parent or guardian' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make contact 3 primary' }));
    fireEvent.click(saveButton());
    expect(screen.getByText('Enter the name, or remove this contact.')).toBeInTheDocument();
    expect(screen.getByText('Enter the relationship.')).toBeInTheDocument();
    expect(saves()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Remove contact 3' }));
    fireEvent.click(saveButton());
    expect(await screen.findByText('Details saved.')).toBeInTheDocument();
    expect(saves()[0].guardians.map(guardian => guardian.primaryContact)).toEqual([true, false]);
  });

  it('shows an application with other details and corrects it only when asked, with a reason', async () => {
    student = { ...record, lrn: null };
    changes = { ...changes, applicationsWithOtherDetails: [{ id: 10, applicationNumber: 'APP-10', fields: [{ field: 'first_name', value: 'Anaa' }, { field: 'lrn', value: '655302417208' }] }] };
    show();
    expect(await screen.findByText('Application APP-10 shows: First name Anaa, LRN 655302417208.')).toBeInTheDocument();
    await edit();
    expect(saveButton()).toBeDisabled();
    const box = screen.getByRole('checkbox', { name: 'Correct the application to match these details' });
    expect(box).toHaveAccessibleDescription(/LRN 655302417208/);
    fireEvent.click(box);
    fireEvent.click(saveButton());
    expect(screen.getByLabelText(/Reason for this change/)).toHaveFocus();
    expect(saves()).toHaveLength(0);
    type(/Reason for this change/, 'The LRN belongs to another learner');
    changes = { items: [{ occurredAt: '2026-08-10T02:00:00Z', actor: 'Registrar One', reason: 'The LRN belongs to another learner', guardiansChanged: false, applicationsCorrected: true, fields: [] }], documentsWithOldDetails: [], applicationsWithOtherDetails: [] };
    fireEvent.click(saveButton());
    expect(await screen.findByText('Application corrected to match')).toBeInTheDocument();
    expect(saves()[0]).toMatchObject({ lrn: null, correctApplications: true, reason: 'The LRN belongs to another learner' });
    expect(screen.queryByText(/Application APP-10 shows/)).not.toBeInTheDocument();
  });

  it('leaves the application alone when only another field is corrected', async () => {
    changes = { ...changes, applicationsWithOtherDetails: [{ id: 10, applicationNumber: 'APP-10', fields: [{ field: 'middle_name', value: null }] }] };
    show();
    expect(await screen.findByText('Application APP-10 shows: Middle name not recorded.')).toBeInTheDocument();
    await edit();
    fireEvent.change(phone(), { target: { value: '09190000000' } });
    fireEvent.click(saveButton());
    expect(await screen.findByText('Details saved.')).toBeInTheDocument();
    expect(saves()[0]).toMatchObject({ correctApplications: false, reason: null });
  });

  it('keeps a stored value for sex that the form does not offer', async () => {
    student = { ...record, sex: 'Prefer not to say' };
    show();
    await edit();
    expect(screen.getByLabelText('Sex')).toHaveValue('Prefer not to say');
    expect(within(screen.getByLabelText('Sex')).getAllByRole('option').map(option => option.textContent)).toEqual(['Not recorded', 'Male', 'Female', 'Prefer not to say']);
  });

  it('keeps what was typed after a conflict and reloads only when asked', async () => {
    show();
    await edit();
    type('Email', 'typed@example.invalid');
    save = () => { student = { ...record, version: 4, email: 'other@example.invalid' }; throw conflict('This student changed in another session. Reload before saving.'); };
    fireEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('changed in another session');
    const reload = await screen.findByRole('button', { name: 'Reload details' });
    expect(screen.getByLabelText('Email')).toHaveValue('typed@example.invalid');
    fireEvent.click(reload);
    expect(screen.getByLabelText('Email')).toHaveValue('other@example.invalid');
    expect(saveButton()).toBeDisabled();
  });

  it('does not offer a reload when the LRN is taken, because the record is still current', async () => {
    show();
    await edit();
    type('LRN', '999999999999');
    type(/Reason for this change/, 'Checked');
    save = () => { throw conflict('Another student record already has this LRN. Check both records before changing it.'); };
    fireEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('already has this LRN');
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Reload details' })).not.toBeInTheDocument();
  });

  it('asks before unsaved changes are lost, and keeps them while visiting another tab', async () => {
    show();
    await edit();
    fireEvent.change(phone(), { target: { value: '09190000000' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(screen.queryByRole('form', { name: 'Edit student details' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ben Cruz/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('heading', { name: 'Ana Santos' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(phone()).toHaveValue('09190000000');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(await screen.findByRole('button', { name: 'Edit details' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ben Cruz/ }));
    expect(await screen.findByRole('heading', { name: 'Ben Cruz' })).toBeInTheDocument();
    expect(saves()).toHaveLength(0);
  });

  it('lists changes and the issued documents that still show the old details', async () => {
    changes = {
      items: [
        { occurredAt: '2026-08-10T02:00:00Z', actor: 'Registrar One', reason: 'Checked the PSA birth certificate', guardiansChanged: true, fields: [{ field: 'first_name', from: 'Ana', to: 'Anna' }, { field: 'suffix', from: null, to: 'Jr.' }] },
        { occurredAt: '2026-08-01T02:00:00Z', actor: null, reason: null, guardiansChanged: false, fields: [{ field: 'active' }] },
      ],
      documentsWithOldDetails: [{ id: 'x', documentType: 'TOR', generatedAt: '2026-07-01T02:00:00Z' }],
    };
    show();
    const [first, second] = within(await screen.findByRole('region', { name: 'Changes' })).getAllByRole('listitem').slice(1);
    const region = screen.getByRole('region', { name: 'Changes' });
    expect(region).toHaveTextContent('1 issued document still shows the old details. It cannot be changed. Issue a new one if the student needs it.');
    expect(region).toHaveTextContent('Transcript of Records (TOR), issued');
    expect(within(region).getByRole('link', { name: 'Open Official Documents' })).toHaveAttribute('href', '/documents/official');
    expect(first).toHaveTextContent('First name: Ana → Anna');
    expect(first).toHaveTextContent('Suffix: Not recorded → Jr.');
    expect(first).toHaveTextContent('Parents or guardians changed');
    expect(first).toHaveTextContent('Reason: Checked the PSA birth certificate');
    expect(first).toHaveTextContent('Registrar One');
    expect(second).toHaveTextContent('Record status changed');
    expect(second).toHaveTextContent('System');
    expect(second).not.toHaveTextContent('Parents or guardians changed');
    // A link inside the form would drop typed corrections without asking.
    await edit();
    expect(screen.queryByRole('link', { name: 'Open Official Documents' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('link', { name: 'Open Official Documents' })).toBeInTheDocument();
  });
});
