import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import StaffAccounts from '../StaffAccounts.jsx';
import AcademicSetup from '../AcademicSetup.jsx';
import AcademicAssignments from '../academic/AcademicAssignments.jsx';
import GradeApprovals from '../academic/GradeApprovals.jsx';
import { api } from '../api/client.js';
import { setAccessToken } from '../api.js';

vi.mock('../auth/AuthContext.jsx', () => ({
  useAuth: () => ({
    user: { userId: 1, fullName: 'Admin User', grants: [{ campusId: 1, campusCode: 'ILIGAN', role: 'ROLE_ADMIN' }] },
    roles: ['admin', 'registrar'],
  }),
}));

HTMLDialogElement.prototype.showModal ??= function showModal() {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function close() {
  this.open = false;
};

afterEach(() => {
  cleanup();
  setAccessToken(null);
  vi.restoreAllMocks();
});

describe('ICI2-104 redesigned screens (chips, filters, two-pane overlaps, drawers)', () => {
  it('User Accounts: filters by status chip and opens account editor in a Drawer', async () => {
    api.defaults.adapter = async config => {
      if (config.url === '/admin/accounts/reference-data') {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            roles: [
              { code: 'ROLE_REGISTRAR', name: 'Registrar' },
              { code: 'ROLE_TEACHER', name: 'Teacher' },
            ],
            campuses: [{ id: 1, name: 'Iligan Main' }],
          },
        };
      }
      if (config.url.startsWith('/admin/accounts')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            total: 2,
            items: [
              {
                id: 10,
                username: 'maria_reg',
                fullName: 'Maria Registrar',
                email: 'maria@ici.edu',
                active: true,
                passwordChangeRequired: false,
                version: 'v1',
                grants: [{ role: 'ROLE_REGISTRAR', campusId: 1, campus: 'Iligan Main' }],
              },
              {
                id: 11,
                username: 'old_teacher',
                fullName: 'Old Teacher',
                email: 'old@ici.edu',
                active: false,
                passwordChangeRequired: true,
                version: 'v2',
                grants: [{ role: 'ROLE_TEACHER', campusId: 1, campus: 'Iligan Main' }],
              },
            ],
          },
        };
      }
      throw { config, response: { status: 404 } };
    };

    render(
      <MemoryRouter>
        <StaffAccounts />
      </MemoryRouter>
    );

    expect(await screen.findByText('Maria Registrar')).toBeInTheDocument();
    expect(screen.getByText('Old Teacher')).toBeInTheDocument();

    // Filter using status chips
    fireEvent.click(screen.getByRole('button', { name: /Inactive/i }));
    expect(screen.queryByText('Maria Registrar')).not.toBeInTheDocument();
    expect(screen.getByText('Old Teacher')).toBeInTheDocument();

    // Open Edit drawer
    fireEvent.click(screen.getByRole('button', { name: 'Edit old_teacher' }));
    expect(screen.getByRole('dialog', { name: 'Edit staff access: old_teacher' })).toBeInTheDocument();
  });

  it('Academic Setup: renders tabbed views (years, terms, periods, subjects) with summary tiles and availability chips', async () => {
    api.defaults.adapter = async config => {
      if (config.url === '/setup/academic-years') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: [{ id: 1, label: '2026-2027', starts_on: '2026-06-01', ends_on: '2027-04-30', version: 1 }] };
      }
      if (config.url === '/setup/terms') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: [{ id: 2, academic_year_id: 1, code: 'S1', name: '1st Sem', starts_on: '2026-06-01', ends_on: '2026-10-31', version: 1 }] };
      }
      if (config.url === '/setup/grading-periods') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: [] };
      }
      if (config.url === '/setup/subjects') {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: [
            { id: 10, code: 'MATH11', name: 'General Math', units: 3, active: true, version: 1 },
            { id: 11, code: 'OLD10', name: 'Legacy Subject', units: 2, active: false, version: 1 },
          ],
        };
      }
      return { status: 200, statusText: 'OK', headers: {}, config, data: { campuses: [] } };
    };

    render(
      <MemoryRouter>
        <AcademicSetup />
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Academic setup' })).toBeInTheDocument();
    expect(await screen.findByText('2026-2027')).toBeInTheDocument();

    // Switch to Subjects tab and filter by Inactive chip
    fireEvent.click(screen.getByRole('tab', { name: /Subjects/i }));
    expect(await screen.findByText('General Math')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Inactive' }));
    expect(screen.queryByText('General Math')).not.toBeInTheDocument();
    expect(screen.getByText('Legacy Subject')).toBeInTheDocument();
  });

  it('Teacher & Adviser Assignments: flags adviser and offering overlaps before saving', async () => {
    api.defaults.adapter = async config => {
      if (config.url === '/setup/academic-years') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: [{ id: 1, label: '2026-2027' }] };
      }
      if (config.url === '/setup/terms') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: [{ id: 2, academic_year_id: 1, name: 'First Term', code: 'T1' }] };
      }
      if (config.url === '/enrollment/reference-data') {
        return { status: 200, statusText: 'OK', headers: {}, config, data: { campuses: [{ id: 3, name: 'Iligan Main' }], terms: [], programs: [], advisers: [] } };
      }
      if (config.url.startsWith('/academic/assignments')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: {
            sections: [
              { id: 10, name: 'STEM 11-A', gradeLevel: 'Grade 11', room: 'R1', capacity: 40, adviserId: 20, adviser: 'Ana Adviser', version: 1 },
              { id: 11, name: 'STEM 11-B', gradeLevel: 'Grade 11', room: 'R2', capacity: 40, adviserId: null, adviser: null, version: 1 },
            ],
            classes: [
              { classId: 30, sectionId: 10, section: 'STEM 11-A', subjectId: 40, subjectCode: 'MATH', subject: 'Mathematics', teacherId: 50, teacher: 'Tom Teacher', version: 1 },
            ],
            teachers: [{ id: 50, name: 'Tom Teacher' }, { id: 51, name: 'New Teacher' }],
            advisers: [{ id: 20, name: 'Ana Adviser' }, { id: 21, name: 'Ben Adviser' }],
            subjects: [{ id: 40, code: 'MATH', name: 'Mathematics', units: 3 }],
          },
        };
      }
      throw { config, response: { status: 404 } };
    };

    render(
      <MemoryRouter>
        <AcademicAssignments />
      </MemoryRouter>
    );

    await screen.findByRole('heading', { name: 'Class offerings' });

    // Create offering defaults to STEM 11-A + MATH which already exists -> overlap flagged immediately before saving!
    expect(screen.getByText(/STEM 11-A already has an offering for MATH/i)).toBeInTheDocument();

    // Assign Ana Adviser to STEM 11-B too -> flags adviser overlap before clicking Save adviser!
    fireEvent.change(screen.getByRole('combobox', { name: 'Teacher Adviser for STEM 11-B' }), {
      target: { value: '20' },
    });
    expect(screen.getByText(/already advising STEM 11-A in this term/i)).toBeInTheDocument();
  });

  it('Grade Approvals: shows per-subject summary with unsubmitted counts and opens details in a Drawer', async () => {
    const grade = { gradeVersion: 2, campusId: 1, studentName: 'Dela Cruz, Maria Angela', subject: 'Mathematics 9', section: '9-Rizal', value: 78 };
    const first = { ...grade, id: 101, status: 'pending', proposedValue: 85 };
    const second = { ...first, id: 102, studentName: 'Reyes, Joshua Miguel', subject: 'Science 9' };
    const originalAdapter = api.defaults.adapter;
    api.defaults.adapter = async config => ({
      status: 200, statusText: 'OK', headers: {}, config,
      data: config.url === '/academic/grade-corrections/101'
        ? { id: 101, version: 1, status: 'pending', grade, originalValue: 78, proposedValue: 85, requestedBy: 2,
            justification: 'Quiz 4 and the periodical exam were encoded under the wrong learner.' }
        : { items: [first, second], total: 2 },
    });
    try {
      render(
        <MemoryRouter initialEntries={['/academic/grade-approvals']}>
          <GradeApprovals />
        </MemoryRouter>
      );

      expect(await screen.findByRole('heading', { name: 'Per-subject approval summary' })).toBeInTheDocument();
      expect(screen.getAllByText('0 unsubmitted').length).toBeGreaterThan(0);
      expect(screen.getByText('Dela Cruz, Maria Angela')).toBeInTheDocument();
      expect(screen.getByText('Reyes, Joshua Miguel')).toBeInTheDocument();

      // Filter queue by clicking Mathematics 9 subject card
      fireEvent.click(screen.getByRole('button', { name: /Mathematics 9/i }));
      expect(screen.getByText('Dela Cruz, Maria Angela')).toBeInTheDocument();
      expect(screen.queryByText('Reyes, Joshua Miguel')).not.toBeInTheDocument();

      // Open full details in a Drawer
      fireEvent.click(screen.getByRole('button', { name: 'Review request 101' }));
      expect(await screen.findByRole('dialog', { name: 'Review correction #101' })).toBeInTheDocument();
      expect(await screen.findAllByText(/Quiz 4 and the periodical exam were encoded under the wrong learner/i))
        .toHaveLength(2);
    } finally {
      api.defaults.adapter = originalAdapter;
    }
  });
});
