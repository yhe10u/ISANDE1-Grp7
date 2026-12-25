import { apiRequest } from '../api.js';

/**
 * Reads every page of a list, 100 rows at a time, for lists that must be complete on screen.
 * `keyOf` names the row: pass it when only some rows have an enrollment, because the two kinds of id can be equal.
 * A failed page, or rows that moved between two pages, fails the whole read, so a partial list never looks complete.
 */
export async function loadAllPages(path, options, keyOf = row => row.enrollmentId ?? row.id) {
  const read = page => apiRequest(`${path}${path.includes('?') ? '&' : '?'}page=${page}&size=100`, options);
  const first = await read(0);
  const items = [...(first?.items ?? [])];
  const total = first?.total ?? 0;
  for (let page = 1; items.length < total; page++) {
    const next = await read(page);
    items.push(...next.items);
    const distinct = new Set(items.map(keyOf)).size;
    if (!next.items.length || next.total !== total || distinct !== items.length) {
      throw new Error('The list changed while it was loading. Try again.');
    }
  }
  return { ...first, items };
}
