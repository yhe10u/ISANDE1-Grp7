import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../api.js';
import { addClassMember, loadClassRoster, removeClassMember, searchClassCandidates, syncClassMembers } from '../academic/assignmentApi.js';
import { loadClassGradebook, saveGradeDraft } from '../academic/gradeEntryApi.js';
import { deriveReadinessState } from '../academic/gradeFinalizationApi.js';
vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));
beforeEach(() => apiRequest.mockReset());

const filters = { academicYearId: '1', termId: '2', campusId: '3' };

describe('class roster adapter', () => {
  it('uses the documented roster endpoints', async () => {
    apiRequest.mockResolvedValue({});
    await loadClassRoster(30, filters);
    await searchClassCandidates(30, { ...filters, search: 'dela peña & co' });
    await syncClassMembers(30, filters);
    await addClassMember(30, { ...filters, enrollmentId: 9 });
    await removeClassMember(30, { ...filters, enrollmentId: 9 });
    await removeClassMember(30, { ...filters, enrollmentId: 9, draftGrades: 2 });
    const base = '/api/academic/class-offerings/30';
    expect(apiRequest.mock.calls.map(([path, options]) => [options?.method ?? 'GET', path])).toEqual([
      ['GET', `${base}/members?academicYearId=1&termId=2`],
      ['GET', `${base}/member-candidates?academicYearId=1&termId=2&search=dela+pe%C3%B1a+%26+co`],
      ['POST', `${base}/members/sync?academicYearId=1&termId=2`],
      ['POST', `${base}/members`],
      ['DELETE', `${base}/members/9?academicYearId=1&termId=2&discardDrafts=false&expectedDrafts=0`],
      ['DELETE', `${base}/members/9?academicYearId=1&termId=2&discardDrafts=true&expectedDrafts=2`],
    ]);
    expect(JSON.parse(apiRequest.mock.calls[3][1].body)).toEqual({ academicYearId: 1, termId: 2, enrollmentId: 9 });
  });
});

describe('grade draft adapter', () => {
  it('leaves out submitted rows, so a student who joined late can be saved', async () => {
    const response = {
      class: {}, state: 'draft', period: { id: 7, code: 'Q1', status: 'open' },
      students: [{ enrollmentId: 1, name: 'Ana', value: 88, state: 'submitted', version: 1 }, { enrollmentId: 2, name: 'Late', value: null, mark: null, state: 'draft', version: null }],
    };
    apiRequest.mockResolvedValue(response);
    const book = await loadClassGradebook(30, 7, filters);
    expect(book.submission).toBe('draft');
    expect(book.students.map(student => student.locked)).toEqual([true, false]);
    await saveGradeDraft(30, 7, { ...book.grades, 2: { value: '79.5', kind: 'numeric' } }, book.students, filters);
    expect(JSON.parse(apiRequest.mock.calls[1][1].body).entries).toEqual([{ enrollmentId: 2, value: 79.5, mark: null, version: null }]);
  });
});

describe('finalization readiness', () => {
  it('does not wait on a teacher when a student joined after the period was finalized', () => {
    expect(deriveReadinessState({ totalRecords: 30, submittedRecords: 29, approved: true })).toBe('Approved');
    expect(deriveReadinessState({ totalRecords: 30, submittedRecords: 29, approved: false })).toBe('Waiting on teacher');
    expect(deriveReadinessState({ totalRecords: 30, submittedRecords: 30, approved: false })).toBe('Needs approval');
  });
});
