import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import App from '../App.jsx';
import { setAccessToken } from '../api.js';
import { api } from '../api/client.js';
import { AuthProvider } from '../auth/AuthContext.jsx';
import { DRAFT_STORAGE_KEY } from '../enrollment/studentSubmissionApi.js';

const CATALOG = {
  campuses: [{ id: 1, name: 'Iligan Main' }, { id: 2, name: 'Kapatagan' }],
  programs: [{ id: 10, code: 'STEM', name: 'Science', category: 'SHS' }, { id: 12, code: 'TVL_ICT', name: 'ICT', category: 'SHS' }],
  terms: [{ id: 100, name: 'First Semester', academicYear: '2026-2027' }],
  vouchers: [{ code: 'REGULAR', name: 'Regular' }, { code: 'ESC', name: 'ESC' }],
  requirementTypes: [{ code: 'PSA', name: 'PSA Birth Certificate', mandatory: true }, { code: 'FORM137', name: 'Report Card', mandatory: true }],
};
const IDENTITY = { lrnStatus: 'yes', lrn: '123456789012', psaBirthCertNo: null, lastName: 'Santos', firstName: 'Ana', middleName: null, extensionName: null, birthDate: '2009-01-01', sex: 'Prefer not to say' };
const GUARDIANS = [
  { fullName: 'Maria Santos', relationship: 'mother', phone: '09170000001', address: '1 First St', primaryContact: false },
  { fullName: 'Jose Santos', relationship: 'father', phone: '09170000002', address: null, primaryContact: true },
];
const opened = extra => ({ applicationNumber: 'APP-10', message: 'The birth date does not match.', expiresAt: '2026-12-30T01:00:00Z', documents: [], details: null, ...extra });
const DRAFT = JSON.stringify({ values: { firstName: 'Draft', lastName: 'Of Sibling' }, step: 1, maxStep: 1, savedAt: '2026-12-01T00:00:00Z' });

let reply, submitted, submitResult, requests, address;
function Address() { address = useLocation(); return null; }

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(DRAFT_STORAGE_KEY, DRAFT);
  setAccessToken(null);
  requests = []; submitted = null; submitResult = null; reply = opened({ documents: [{ code: 'PSA', name: 'PSA Birth Certificate' }] });
  let captchas = 0;
  api.defaults.adapter = async config => {
    requests.push(config);
    const ok = data => ({ status: 200, statusText: 'OK', headers: {}, config, data });
    if (config.url === '/public/enrollment/reference-data') return ok(CATALOG);
    if (config.url === '/public/enrollment/captcha') return ok({ provider: 'self-hosted', prompt: 'What is 3 + 4?', token: `token-${++captchas}` });
    if (config.url === '/public/enrollment/corrections/open') {
      if (reply instanceof Error) throw { config, response: { status: 404, data: { detail: reply.message } } };
      return ok(reply);
    }
    if (config.url === '/public/enrollment/corrections/submit') {
      submitted = config.data;
      if (submitResult) throw { config, response: submitResult.response };
      return ok({ applicationNumber: 'APP-10', receivedAt: '2026-12-25T01:00:00Z' });
    }
    throw { config, response: { status: 404, data: { detail: `Not mocked: ${config.url}` } } };
  };
});
afterEach(() => { cleanup(); window.localStorage.clear(); vi.restoreAllMocks(); });

function show(path = '/apply/correct#number=APP-10&code=ABCD-EFGH-JKLM') {
  render(<MemoryRouter initialEntries={[path]}><AuthProvider><App /><Address /></AuthProvider></MemoryRouter>);
}
async function openApplication() {
  show();
  fireEvent.change(await screen.findByLabelText('CAPTCHA answer'), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open my application' }));
  await screen.findByRole('heading', { name: 'What the registrar asked you to correct' });
}
const correction = () => JSON.parse(submitted.get('correction'));

describe('Applicant correction page', () => {
  it('fills in the number and the code from the link and takes them out of the address', async () => {
    show();
    expect(await screen.findByLabelText(/Application number/)).toHaveValue('APP-10');
    expect(screen.getByLabelText(/Correction code/)).toHaveValue('ABCD-EFGH-JKLM');
    expect(address.pathname).toBe('/apply/correct');
    expect(address.hash).toBe('');
    fireEvent.change(await screen.findByLabelText('CAPTCHA answer'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open my application' }));
    await screen.findByText('The birth date does not match.');
    const request = requests.find(item => item.url.endsWith('/corrections/open'));
    expect(JSON.parse(request.data)).toEqual({ applicationNumber: 'APP-10', code: 'ABCD-EFGH-JKLM', captchaToken: 'token-1', captchaAnswer: '7' });
    expect(requests.map(item => item.url).join()).not.toContain('ABCD');
  });

  it('says why nothing opened, keeps what was typed and asks a new question', async () => {
    reply = new Error('We could not open a correction with this number and code.');
    show('/apply/correct');
    fireEvent.click(await screen.findByRole('button', { name: 'Open my application' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter your application number and your correction code.');
    fireEvent.change(screen.getByLabelText(/Application number/), { target: { value: 'APP-99' } });
    fireEvent.change(screen.getByLabelText(/Correction code/), { target: { value: 'wrong' } });
    fireEvent.change(await screen.findByLabelText('CAPTCHA answer'), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open my application' }));
    expect(await screen.findByText('We could not open a correction with this number and code.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Application number/)).toHaveValue('APP-99');
    await waitFor(() => expect(requests.filter(item => item.url.endsWith('/captcha'))).toHaveLength(2));
  });

  it('shows only the details that were asked for, sends only those, and leaves a saved draft alone', async () => {
    reply = opened({ details: { groups: ['identity', 'guardians'], answers: { ...IDENTITY, guardians: GUARDIANS, referredBy: null }, psaNumberOnFile: true } });
    await openApplication();
    expect(screen.getByText('Step 1 of 2')).toBeInTheDocument();
    expect(screen.getByLabelText(/^First Name/)).toHaveValue('Ana');
    expect(screen.getByLabelText(/^Sex/)).toHaveValue('Prefer not to say');
    expect(screen.getByLabelText(/PSA Birth Certificate No/)).toHaveAttribute('placeholder', 'On file, leave blank to keep');
    expect(screen.queryByLabelText(/Contact Number/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Mother Tongue')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save progress' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Saved draft active/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Date of Birth/), { target: { value: '2010-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const first = screen.getByRole('group', { name: 'Parent or guardian 1' });
    expect(within(first).getByLabelText(/Full name/)).toHaveValue('Maria Santos');
    expect(screen.getByRole('group', { name: 'Parent or guardian 2 (contacted first)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove this person' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add another person' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByText('Enter the full name.')).toBeInTheDocument();
    expect(submitted).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove this person' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));

    const done = await screen.findByRole('heading', { name: 'Your correction was sent. The registrar will check it again.' });
    expect(done).toHaveFocus();
    expect(correction()).toEqual({ applicationNumber: 'APP-10', code: 'ABCD-EFGH-JKLM', details: { ...IDENTITY, birthDate: '2010-01-01', guardians: GUARDIANS, referredBy: null } });
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toBe(DRAFT);
  });

  it('shows campus and term as fixed text', async () => {
    reply = opened({ details: { groups: ['enrollment'], campus: 'Iligan Main', term: '2026-2027 / First Semester', answers: {
      gradeLevel: 'Grade 10', programId: 10, track: 'ACADEMIC', category: 'new', voucher: 'REGULAR', learningModalities: [], learningModalityOther: null, campusId: 1, termId: 100 } } });
    await openApplication();
    expect(screen.getByText('Iligan Main')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Preferred Campus|Academic Term/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Step 1/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Grade Level/)).toHaveValue('Grade 10');
    await screen.findByRole('option', { name: /ESC/ });
    fireEvent.change(screen.getByLabelText('Voucher Classification'), { target: { value: 'ESC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    await screen.findByText(/Your correction was sent/);
    expect(correction().details).toMatchObject({ campusId: 1, termId: 100, programId: 10, track: 'ACADEMIC', voucher: 'ESC', gradeLevel: 'Grade 10' });
  });

  it('asks only for the documents the registrar chose', async () => {
    reply = opened({ documents: [{ code: 'PSA', name: 'PSA Birth Certificate' }] });
    await openApplication();
    expect(screen.queryByLabelText('Upload Report Card')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send correction' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Attach a document first.');
    const file = new File(['%PDF-1.4'], 'psa.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Upload PSA Birth Certificate'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    await screen.findByText(/Your correction was sent/);
    expect(correction().details).toBeNull();
    expect(submitted.getAll('documentCodes')).toEqual(['PSA']);
    expect(submitted.get('files').name).toBe('psa.pdf');
  });

  it('names what is left out before the code is used up', async () => {
    reply = opened({ documents: [{ code: 'PSA', name: 'PSA Birth Certificate' }, { code: 'FORM137', name: 'Report Card' }],
      details: { groups: ['contact'], answers: { phone: '09170000009', email: 'ana@example.invalid' } } });
    await openApplication();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByText('Change something or attach a document first.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Upload PSA Birth Certificate'), { target: { files: [new File(['%PDF-1.4'], 'psa.pdf', { type: 'application/pdf' })] } });
    // Pressing twice by accident does not send it.
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByText(/You did not attach: Report Card\. You did not change any details\./)).toHaveTextContent('The code stops working after you send');
    expect(submitted).toBeNull();

    // The warning follows what is filled in.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByText(/You did not attach/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Contact Number/), { target: { value: '09179999999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByText(/You did not attach: Report Card\. The code/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }));
    await screen.findByText(/Your correction was sent/);
    expect(correction().details).toMatchObject({ phone: '09179999999' });
    expect(submitted.getAll('documentCodes')).toEqual(['PSA']);
  });

  it('keeps the answers after a refusal and warns only when the correction may have arrived', async () => {
    reply = opened({ details: { groups: ['contact'], answers: { phone: '09170000009', email: 'ana@example.invalid' } } });
    await openApplication();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send correction' })).toBeEnabled());
    submitResult = { response: { status: 400, data: { detail: 'Change something or attach a document first.' } } };
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Change something or attach a document first.');
    submitResult = { response: undefined };
    fireEvent.change(screen.getByLabelText(/Contact Number/), { target: { value: '09179999999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send correction' }));
    expect(await screen.findByText(/your correction may have arrived/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Contact Number/)).toHaveValue('09179999999');
  });

  it('is reachable from the enrollment page', async () => {
    window.localStorage.clear();
    show('/apply');
    fireEvent.click(await screen.findByRole('link', { name: 'Correct my application' }));
    expect(await screen.findByRole('heading', { name: 'Correct My Application' })).toBeInTheDocument();
  });
});
