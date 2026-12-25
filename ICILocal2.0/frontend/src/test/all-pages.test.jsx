import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../api.js';
import { loadAllPages } from '../api/pages.js';
import { loadAdviserRisks } from '../academic/studentMonitoringApi.js';
import { loadPolicies } from '../reporting/honorsApi.js';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));

const rows = Array.from({ length: 230 }, (_, index) => ({ id: index + 1 }));
const serve = async path => {
  const params = new URL(path, 'http://local').searchParams;
  const page = Number(params.get('page')), size = Number(params.get('size'));
  return { items: rows.slice(page * size, (page + 1) * size), total: rows.length, page, size, asOf: '2026-11-27' };
};

beforeEach(() => { apiRequest.mockReset(); });

describe('lists that must be complete', () => {
  it('reads every page and keeps the other fields', async () => {
    apiRequest.mockImplementation(serve);
    const result = await loadAllPages('/api/sections');
    expect(result.items).toEqual(rows);
    expect(result.asOf).toBe('2026-11-27');
    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual([0, 1, 2].map(page => `/api/sections?page=${page}&size=100`));
  });

  it('takes a row key for lists that mix two kinds of id', async () => {
    // Application 130 has no enrollment yet, and application 1 has enrollment 130.
    const mixed = rows.map(row => (row.id === 1 ? { id: 1, enrollmentId: 130 } : row));
    apiRequest.mockImplementation(async path => {
      const page = Number(new URL(path, 'http://local').searchParams.get('page'));
      return { items: mixed.slice(page * 100, (page + 1) * 100), total: mixed.length };
    });
    await expect(loadAllPages('/api/enrollment/applications')).rejects.toThrow('The list changed');
    expect((await loadAllPages('/api/enrollment/applications', undefined, row => row.id)).items).toHaveLength(230);
  });

  it('fails as a whole when one page fails or comes back short', async () => {
    apiRequest.mockImplementation(path => path.includes('page=1') ? Promise.reject(new Error('Page unavailable.')) : serve(path));
    await expect(loadAllPages('/api/sections')).rejects.toThrow('Page unavailable.');
    apiRequest.mockImplementation(async path => path.includes('page=1') ? { items: [], total: 230 } : serve(path));
    await expect(loadAllPages('/api/sections')).rejects.toThrow('The list changed');
  });

  it('fails when a row moves or leaves between two pages', async () => {
    const moved = [rows[139], ...rows.filter(row => row.id !== 140)];
    const shorter = rows.slice(1);
    for (const later of [moved, shorter]) {
      apiRequest.mockImplementation(async path => {
        const page = Number(new URL(path, 'http://local').searchParams.get('page'));
        const list = page ? later : rows;
        return { items: list.slice(page * 100, (page + 1) * 100), total: list.length };
      });
      await expect(loadAllPages('/api/guidance/risks')).rejects.toThrow('The list changed');
    }
  });

  it('gives an adviser the whole section and the honor screen every policy', async () => {
    apiRequest.mockImplementation(serve);
    expect((await loadAdviserRisks({ termId: '14', sectionId: '21' })).items).toHaveLength(230);
    expect(apiRequest).toHaveBeenCalledWith('/api/guidance/risks?termId=14&sectionId=21&page=2&size=100', {});
    expect((await loadPolicies({ campusId: '1', programId: '' })).items).toHaveLength(230);
    expect(apiRequest).toHaveBeenCalledWith('/api/honors/policies?campusId=1&page=2&size=100', {});
  });
});
