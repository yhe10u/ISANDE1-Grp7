import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from './api.js';
import { useAuth } from './auth/AuthContext.jsx';
import GuidancePolicyPanel from './reporting/GuidancePolicyPanel.jsx';
import { Button, Dialog, FilterChip, StatTile, StatusChip } from './ui/components.jsx';
import './ui/redesign-screens.css';

const definitions = {
  years: {
    label: 'Academic years',
    singular: 'academic year',
    endpoint: 'academic-years',
    fields: [
      { key: 'label', label: 'Year label', maxLength: 20 },
      { key: 'startsOn', column: 'starts_on', label: 'Start date', type: 'date' },
      { key: 'endsOn', column: 'ends_on', label: 'End date', type: 'date' },
    ],
  },
  terms: {
    label: 'Terms',
    singular: 'term',
    endpoint: 'terms',
    fields: [
      { key: 'academicYearId', column: 'academic_year_id', label: 'Academic year', type: 'parent', source: 'years' },
      { key: 'code', label: 'Term code', maxLength: 20 },
      { key: 'name', label: 'Term name', maxLength: 200 },
      { key: 'startsOn', column: 'starts_on', label: 'Start date', type: 'date' },
      { key: 'endsOn', column: 'ends_on', label: 'End date', type: 'date' },
    ],
  },
  periods: {
    label: 'Grading periods',
    singular: 'grading period',
    endpoint: 'grading-periods',
    fields: [
      { key: 'termId', column: 'term_id', label: 'Term', type: 'parent', source: 'terms' },
      { key: 'code', label: 'Period code', maxLength: 20 },
      { key: 'sequence', label: 'Sequence', type: 'number', min: 1, max: 32767, step: 1 },
      { key: 'startsOn', column: 'starts_on', label: 'Start date', type: 'date' },
      { key: 'endsOn', column: 'ends_on', label: 'End date', type: 'date' },
    ],
  },
  subjects: {
    label: 'Subjects',
    singular: 'subject',
    endpoint: 'subjects',
    fields: [
      { key: 'code', label: 'Subject code', maxLength: 40 },
      { key: 'name', label: 'Subject name', maxLength: 200 },
      { key: 'units', label: 'Units', type: 'number', min: '0.01', max: '999.99', step: '.01' },
      { key: 'active', label: 'Availability', type: 'active' },
    ],
  },
};

async function request(path, options) {
  return apiRequest(`/api/setup/${path}`, options);
}

const fresh = definition => Object.fromEntries(definition.fields.map(field => [field.key, field.type === 'active' ? 'true' : '']));

export default function AcademicSetup() {
  const { user } = useAuth();
  const [tab, setTab] = useState('years');
  const isGuidanceTab = tab === 'guidance';
  const definition = definitions[tab] || definitions.years;

  const [data, setData] = useState({ years: [], terms: [], periods: [], subjects: [] });
  const [campuses, setCampuses] = useState([]);
  const [form, setForm] = useState(() => fresh(definitions.years));
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState('all');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState(null);

  const firstField = useRef(null);
  const tabButtons = useRef({});
  const mounted = useRef(true);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const keys = Object.keys(definitions);
      const values = await Promise.all(keys.map(key => request(definitions[key].endpoint)));
      if (mounted.current) {
        setData(Object.fromEntries(keys.map((key, index) => [key, Array.isArray(values[index]) ? values[index] : []])));
      }
      apiRequest('/api/enrollment/reference-data')
        .then(ref => {
          if (mounted.current && ref?.campuses?.length) setCampuses(ref.campuses);
        })
        .catch(() => {});
    } catch (err) {
      if (mounted.current) setError(err.message);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => setNotice(''), 5000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [notice]);

  function reset(next = tab) {
    setEditing(null);
    if (definitions[next]) setForm(fresh(definitions[next]));
    setErrors({});
    setError('');
  }

  function chooseTab(next) {
    if (busy) return;
    setTab(next);
    setSearch('');
    setAvailabilityFilter('all');
    reset(next);
    setNotice('');
  }

  function parentLabel(source, id) {
    const row = data[source].find(item => String(item.id) === String(id));
    if (!row) return 'Unavailable';
    return source === 'years' ? row.label : `${parentLabel('years', row.academic_year_id)} / ${row.name} (${row.code})`;
  }

  function displayCell(row, field) {
    const value = row[field.column || field.key];
    if (field.type === 'parent') return parentLabel(field.source, value);
    if (field.type === 'active') {
      return <StatusChip tone={value ? 'success' : 'neutral'}>{value ? 'Active' : 'Inactive'}</StatusChip>;
    }
    return value ?? 'Not recorded';
  }

  function edit(row) {
    setEditing(row);
    setError('');
    setErrors({});
    setForm(Object.fromEntries(definition.fields.map(field => [field.key, String(row[field.column || field.key] ?? '')])));
    firstField.current?.focus();
  }

  async function save(event) {
    event.preventDefault();
    setError('');
    setErrors({});
    if (form.startsOn && form.endsOn && form.endsOn < form.startsOn) {
      setError('End date must be on or after start date.');
      return;
    }
    if (tab === 'years' && form.startsOn === form.endsOn) {
      setError('An academic year must end after its start date.');
      return;
    }
    const parent =
      tab === 'terms'
        ? data.years.find(row => String(row.id) === form.academicYearId)
        : tab === 'periods'
          ? data.terms.find(row => String(row.id) === form.termId)
          : null;
    if (parent && (form.startsOn < parent.starts_on || form.endsOn > parent.ends_on)) {
      setError('Choose dates within the selected parent’s start and end dates.');
      return;
    }
    const payload = Object.fromEntries(
      definition.fields.map(field => [
        field.key,
        field.type === 'number' || field.type === 'parent'
          ? Number(form[field.key])
          : field.type === 'active'
            ? form[field.key] === 'true'
            : form[field.key].trim(),
      ])
    );
    if (editing) payload.version = editing.version;
    setBusy(true);
    try {
      await request(definition.endpoint + (editing ? `/${editing.id}` : ''), {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      const message = `${definition.singular[0].toUpperCase() + definition.singular.slice(1)} ${editing ? 'updated' : 'created'}.`;
      reset();
      await load();
      setNotice(message);
    } catch (err) {
      setError(err.message);
      setErrors(err.fields || {});
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    setError('');
    try {
      await request(`${definition.endpoint}/${deleting.id}?version=${deleting.version}`, { method: 'DELETE' });
      if (editing?.id === deleting.id) reset();
      setDeleting(null);
      await load();
      setNotice('Record deleted.');
    } catch (err) {
      setDeleting(null);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const missingParent = definition.fields.find(field => field.type === 'parent' && !data[field.source].length);
  const policyCampuses = campuses.length
    ? campuses
    : Array.from(
        new Map(
          (user?.grants || [])
            .filter(g => g.campusId != null)
            .map(g => [g.campusId, { id: g.campusId, name: g.campusName || g.campusCode || `Campus #${g.campusId}` }])
        ).values()
      );
  const policyTerms = data.terms.map(t => ({
    id: t.id,
    name: t.name,
    academicYear: data.years.find(y => String(y.id) === String(t.academic_year_id))?.label || '',
  }));

  const currentRows = useMemo(() => {
    if (isGuidanceTab) return [];
    const list = data[tab] || [];
    const query = search.trim().toLowerCase();
    return list.filter(row => {
      if (tab === 'subjects') {
        if (availabilityFilter === 'active' && !row.active) return false;
        if (availabilityFilter === 'inactive' && row.active) return false;
      }
      if (!query) return true;
      return definition.fields
        .map(field => {
          const raw = row[field.column || field.key];
          return field.type === 'parent' ? parentLabel(field.source, raw) : String(raw ?? '');
        })
        .join(' ')
        .toLowerCase()
        .includes(query);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, tab, search, availabilityFilter, isGuidanceTab]);

  const allTabs = [
    ...Object.entries(definitions).map(([key, item]) => [key, `${item.label} (${data[key].length})`]),
    ['guidance', 'Guidance thresholds'],
  ];

  return (
    <div className="rd-screen">
      <header className="rd-heading">
        <p className="eyebrow">Academic configuration</p>
        <h1>Academic setup</h1>
        <p>Manage academic years, terms, grading periods, subjects, and risk thresholds.</p>
      </header>

      <section className="rd-tiles" aria-label="Configuration summary">
        <StatTile label="Academic years" value={String(data.years.length)} />
        <StatTile label="Terms" value={String(data.terms.length)} />
        <StatTile label="Grading periods" value={String(data.periods.length)} />
        <StatTile
          label="Subjects"
          value={String(data.subjects.length)}
          hint={`${data.subjects.filter(item => item.active).length} active`}
        />
      </section>

      <div className="rd-tabs" role="tablist" aria-label="Academic configuration">
        {allTabs.map(([key, label], index, items) => (
          <button
            ref={node => {
              tabButtons.current[key] = node;
            }}
            key={key}
            id={`tab-${key}`}
            role="tab"
            tabIndex={tab === key ? 0 : -1}
            aria-selected={tab === key}
            aria-controls="setup-panel"
            disabled={busy}
            onClick={() => chooseTab(key)}
            onKeyDown={event => {
              let next;
              if (event.key === 'ArrowRight') next = items[(index + 1) % items.length][0];
              else if (event.key === 'ArrowLeft') next = items[(index + items.length - 1) % items.length][0];
              else if (event.key === 'Home') next = items[0][0];
              else if (event.key === 'End') next = items.at(-1)[0];
              if (next) {
                event.preventDefault();
                chooseTab(next);
                tabButtons.current[next]?.focus();
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div id="setup-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {error && (
          <div className="notice notice-error" role="alert" style={{ marginBottom: 14 }}>
            {error}{' '}
            <Button variant="secondary" onClick={load} disabled={busy || loading}>
              Reload records
            </Button>
          </div>
        )}
        {loading && <p role="status">Loading setup records…</p>}
        {!loading && isGuidanceTab && <GuidancePolicyPanel campuses={policyCampuses} terms={policyTerms} canConfigure />}

        {!loading && !isGuidanceTab && (
          <div className="rd-split">
            <section className="rd-card" aria-labelledby="setup-form-heading">
              <div className="rd-card-head">
                <div>
                  <h2 id="setup-form-heading">
                    {editing ? `Edit ${definition.singular}` : `Add ${definition.singular}`}
                  </h2>
                  <p>
                    {editing ? 'Update fields and save with optimistic version check.' : `Create a new ${definition.singular} record.`}
                  </p>
                </div>
                {editing && <StatusChip tone="attention">Editing</StatusChip>}
              </div>

              <form className="rd-card-body" onSubmit={save}>
                {missingParent && (
                  <p className="notice" style={{ margin: 0 }}>
                    Create {missingParent.source === 'years' ? 'an academic year' : 'a term'} before adding{' '}
                    {definition.label.toLowerCase()}.
                  </p>
                )}

                {definition.fields.map((field, index) => (
                  <div key={`${tab}-${field.key}`}>
                    <label className="rd-field" htmlFor={`setup-${field.key}`}>
                      {field.label}
                      {field.type === 'parent' || field.type === 'active' ? (
                        <select
                          ref={index === 0 ? firstField : undefined}
                          id={`setup-${field.key}`}
                          required
                          value={form[field.key] ?? ''}
                          disabled={busy || Boolean(editing && field.type === 'parent')}
                          aria-invalid={Boolean(errors?.[field.key])}
                          onChange={event => setForm({ ...form, [field.key]: event.target.value })}
                        >
                          {field.type === 'active' ? (
                            <>
                              <option value="true">Active</option>
                              <option value="false">Inactive</option>
                            </>
                          ) : (
                            <>
                              <option value="">Select {field.label.toLowerCase()}…</option>
                              {data[field.source].map(row => (
                                <option key={row.id} value={row.id}>
                                  {parentLabel(field.source, row.id)}
                                </option>
                              ))}
                            </>
                          )}
                        </select>
                      ) : (
                        <input
                          ref={index === 0 ? firstField : undefined}
                          id={`setup-${field.key}`}
                          type={field.type || 'text'}
                          required
                          maxLength={field.maxLength}
                          min={field.min}
                          max={field.max}
                          step={field.step}
                          value={form[field.key] ?? ''}
                          disabled={busy}
                          aria-invalid={Boolean(errors?.[field.key])}
                          onChange={event => setForm({ ...form, [field.key]: event.target.value })}
                        />
                      )}
                    </label>
                    {errors?.[field.key] && <p className="field-error" style={{ marginTop: 4 }}>{errors[field.key]}</p>}
                  </div>
                ))}

                {editing && definition.fields.some(field => field.type === 'parent') && (
                  <p className="field-help" style={{ margin: 0, fontSize: 12 }}>
                    The parent is fixed to preserve historical assignments. Create a new record for a different parent.
                  </p>
                )}

                <div className="rd-actions">
                  <Button type="submit" variant="primary" disabled={busy || Boolean(missingParent)}>
                    {busy ? 'Saving…' : editing ? 'Save changes' : `Create ${definition.singular}`}
                  </Button>
                  {editing && (
                    <Button variant="secondary" disabled={busy} onClick={() => reset()}>
                      Cancel edit
                    </Button>
                  )}
                </div>
              </form>
            </section>

            <section className="rd-card" aria-labelledby="setup-table-heading">
              <div className="rd-card-head">
                <div>
                  <h2 id="setup-table-heading">{definition.label}</h2>
                  <p>Referenced records are protected from deletion. Edit details to preserve history.</p>
                </div>
                <StatusChip tone="info">{currentRows.length} shown</StatusChip>
              </div>

              <div className="rd-card-body">
                <div className="rd-bar" style={{ padding: 10 }}>
                  <label className="rd-field" htmlFor="setup-filter-search" style={{ flex: '1 1 200px' }}>
                    Filter {definition.label.toLowerCase()}
                    <input
                      id="setup-filter-search"
                      type="search"
                      placeholder={`Search ${definition.label.toLowerCase()}…`}
                      value={search}
                      onChange={event => setSearch(event.target.value)}
                    />
                  </label>
                  {tab === 'subjects' && (
                    <div className="rd-chip-row" role="group" aria-label="Subject availability filter">
                      <FilterChip selected={availabilityFilter === 'all'} onClick={() => setAvailabilityFilter('all')}>
                        All
                      </FilterChip>
                      <FilterChip selected={availabilityFilter === 'active'} onClick={() => setAvailabilityFilter('active')}>
                        Active
                      </FilterChip>
                      <FilterChip selected={availabilityFilter === 'inactive'} onClick={() => setAvailabilityFilter('inactive')}>
                        Inactive
                      </FilterChip>
                    </div>
                  )}
                </div>

                {currentRows.length ? (
                  <div className="rd-table-wrap">
                    <table className="rd-table">
                      <thead>
                        <tr>
                          {definition.fields.map(field => (
                            <th key={field.key} scope="col">
                              {field.label}
                            </th>
                          ))}
                          <th scope="col">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentRows.map(row => (
                          <tr key={row.id}>
                            {definition.fields.map(field => (
                              <td key={field.key}>{displayCell(row, field)}</td>
                            ))}
                            <td>
                              <div className="rd-actions">
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  aria-label={`Edit ${row.name || row.label || row.code}`}
                                  onClick={() => edit(row)}
                                >
                                  Edit
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={busy}
                                  aria-label={`Delete ${row.name || row.label || row.code}`}
                                  onClick={() => setDeleting(row)}
                                >
                                  Delete
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="empty-state">
                    <h3>No {definition.label.toLowerCase()} yet</h3>
                    <p>Add the first {definition.singular} using the form or clear the search filter.</p>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </div>

      <div className="toast" role="status" aria-live="polite">
        {notice}
      </div>

      <Dialog
        open={Boolean(deleting)}
        onClose={() => !busy && setDeleting(null)}
        title={`Delete ${definition.singular}?`}
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDeleting(null)}>
              Keep record
            </Button>
            <Button variant="primary" disabled={busy} onClick={remove}>
              Confirm deletion
            </Button>
          </>
        }
      >
        <p>
          Delete <strong>{deleting?.name || deleting?.label || deleting?.code}</strong>? Referenced records will be kept
          and the service will explain why deletion is blocked.
        </p>
      </Dialog>
    </div>
  );
}
