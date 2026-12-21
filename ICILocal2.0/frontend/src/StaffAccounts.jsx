import { useMemo, useState } from 'react';
import { useAuth } from './auth/AuthContext.jsx';
import { apiRequest } from './api.js';
import { Failure, Pager, useDebouncedValue, useResource } from './EnrollmentWorkspace.jsx';
import { Button, Dialog, Drawer, FilterChip, StatTile, StatusChip } from './ui/components.jsx';
import './ui/redesign-screens.css';

const empty = { username: '', email: '', fullName: '', password: '', role: 'ROLE_REGISTRAR', campusIds: [] };

function AccountEditorDrawer({ account, mode, reference, onClose, onSaved }) {
  const [username, setUsername] = useState(account.username);
  const [name, setName] = useState(account.fullName);
  const [email, setEmail] = useState(account.email);
  const [grants, setGrants] = useState(account.grants.map(({ role, campusId }) => ({ role, campusId })));
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [verified, setVerified] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/admin/accounts/${account.id}${mode === 'reset' ? '/reset-password' : ''}`, {
        method: mode === 'reset' ? 'POST' : 'PUT',
        body: JSON.stringify(
          mode === 'reset'
            ? { password, reason, version: account.version }
            : { username, email, fullName: name, grants, reason, version: account.version }
        ),
      });
      setPassword('');
      onSaved(
        mode === 'reset'
          ? 'Temporary password set. Old sessions are invalid; the staff member must replace it at sign-in.'
          : 'Account access updated. Existing sessions ended; the staff member must sign in again.'
      );
    } catch (e) {
      setConfirm(false);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Drawer
        open
        onClose={() => !busy && onClose()}
        title={`${mode === 'reset' ? 'Recover account password' : 'Edit staff access'}: ${account.username}`}
      >
        <form
          className="rd-drawer-stack"
          onSubmit={event => {
            event.preventDefault();
            setConfirm(true);
          }}
        >
          <Failure error={error} />

          {mode === 'reset' ? (
            <>
              <p className="field-help" style={{ margin: 0 }}>
                Verify the person’s identity through the school’s process before issuing a temporary password. Share it
                privately. The staff member must change it before accessing other workflows.
              </p>
              <label className="rd-field" htmlFor="recovery-password">
                Temporary password
                <input
                  id="recovery-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={72}
                  required
                  value={password}
                  disabled={busy}
                  onChange={event => setPassword(event.target.value)}
                />
              </label>
              <label className="rd-checkbox-item">
                <input
                  type="checkbox"
                  required
                  checked={verified}
                  disabled={busy}
                  onChange={event => setVerified(event.target.checked)}
                />
                <span>I verified this staff member’s identity</span>
              </label>
            </>
          ) : (
            <>
              <label className="rd-field" htmlFor="edit-staff-username">
                Sign-in username
                <input
                  id="edit-staff-username"
                  required
                  maxLength={100}
                  pattern="[A-Za-z0-9._-]+"
                  disabled={busy}
                  value={username}
                  onChange={event => setUsername(event.target.value)}
                />
              </label>
              <label className="rd-field" htmlFor="edit-staff-name">
                Full name
                <input
                  id="edit-staff-name"
                  required
                  maxLength={250}
                  disabled={busy}
                  value={name}
                  onChange={event => setName(event.target.value)}
                />
              </label>
              <label className="rd-field" htmlFor="edit-staff-email">
                Email
                <input
                  id="edit-staff-email"
                  required
                  type="email"
                  maxLength={254}
                  disabled={busy}
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                />
              </label>

              <div className="rd-drawer-stack">
                <strong style={{ fontSize: 13 }}>Role and campus grants</strong>
                {grants.map((grant, index) => (
                  <fieldset key={index} className="rd-grant-box">
                    <legend>Grant {index + 1}</legend>
                    <label className="rd-field" htmlFor={`edit-role-${index}`}>
                      Role {index + 1}
                      <select
                        id={`edit-role-${index}`}
                        value={grant.role}
                        disabled={busy}
                        onChange={event =>
                          setGrants(grants.map((g, i) => (i === index ? { ...g, role: event.target.value } : g)))
                        }
                      >
                        {reference.roles.map(role => (
                          <option key={role.code} value={role.code}>
                            {role.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="rd-field" htmlFor={`edit-campus-${index}`}>
                      Campus {index + 1}
                      <select
                        id={`edit-campus-${index}`}
                        required
                        disabled={busy}
                        value={grant.campusId}
                        onChange={event =>
                          setGrants(
                            grants.map((g, i) => (i === index ? { ...g, campusId: Number(event.target.value) } : g))
                          )
                        }
                      >
                        <option value="">Select campus</option>
                        {reference.campuses.map(campus => (
                          <option key={campus.id} value={campus.id}>
                            {campus.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      variant="secondary"
                      disabled={busy || grants.length <= 1}
                      onClick={() => setGrants(grants.filter((_, i) => i !== index))}
                    >
                      Remove grant {index + 1}
                    </Button>
                  </fieldset>
                ))}
                <Button
                  variant="secondary"
                  disabled={busy || grants.length >= 100}
                  onClick={() => setGrants([...grants, { role: 'ROLE_REGISTRAR', campusId: '' }])}
                >
                  Add role/campus grant
                </Button>
              </div>
            </>
          )}

          <label className="rd-field" htmlFor="account-change-reason">
            Change reason (exclude passwords)
            <textarea
              id="account-change-reason"
              required
              maxLength={2000}
              disabled={busy}
              value={reason}
              onChange={event => setReason(event.target.value)}
            />
          </label>

          <div className="rd-actions">
            <Button type="submit" variant="primary" disabled={busy || (mode === 'reset' && !verified)}>
              Review account change
            </Button>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </Drawer>

      <Dialog
        open={confirm}
        onClose={() => !busy && setConfirm(false)}
        title="Save account change?"
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Confirm'}
            </Button>
          </>
        }
      >
        <p>This affects {account.username} and ends their existing sessions.</p>
        <p>{reason}</p>
      </Dialog>
    </>
  );
}

export default function StaffAccounts() {
  const { user } = useAuth();
  const reference = useResource('/api/admin/accounts/reference-data');
  const [form, setForm] = useState(empty);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null);

  const effectiveSearch = useDebouncedValue(search);
  const directory = useResource(
    `/api/admin/accounts?${new URLSearchParams({ search: effectiveSearch, page: String(page) })}`
  );
  const change = key => event => setForm({ ...form, [key]: event.target.value });

  const items = useMemo(() => directory.data?.items ?? [], [directory.data]);
  const activeCount = items.filter(account => account.active).length;
  const inactiveCount = items.filter(account => !account.active).length;
  const resetPendingCount = items.filter(account => account.passwordChangeRequired).length;

  const visibleItems = useMemo(
    () =>
      items.filter(account => {
        if (statusFilter === 'active' && !account.active) return false;
        if (statusFilter === 'inactive' && account.active) return false;
        if (roleFilter && !account.grants.some(grant => grant.role === roleFilter)) return false;
        return true;
      }),
    [items, statusFilter, roleFilter]
  );

  async function create(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/admin/accounts', { method: 'POST', body: JSON.stringify(form) });
      setForm({ ...empty, campusIds: [] });
      directory.reload();
      setNotice(
        'Staff account created. The person can sign in with the username and password you chose. Share credentials privately.'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(account) {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/admin/accounts/${account.id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ active: !account.active, version: account.version }),
      });
      directory.reload();
      setNotice(
        account.active
          ? 'Account deactivated. Existing sessions are rejected by the server.'
          : 'Account activated.'
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rd-screen">
      <header className="rd-heading">
        <p className="eyebrow">System administration</p>
        <h1>User Accounts</h1>
        <p>Create staff logins, assign role and campus grants, and manage access recovery.</p>
      </header>

      <Failure error={reference.error} reload={reference.reload} />
      <Failure error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <section className="rd-tiles" aria-label="Account summary">
        <StatTile label="Directory total" value={String(directory.data?.total ?? 0)} hint="Matching accounts" />
        <StatTile label="Active on page" value={String(activeCount)} tone="success" />
        <StatTile label="Inactive on page" value={String(inactiveCount)} tone={inactiveCount > 0 ? 'attention' : undefined} />
        <StatTile
          label="Password change due"
          value={String(resetPendingCount)}
          tone={resetPendingCount > 0 ? 'attention' : undefined}
        />
      </section>

      <div className="rd-split">
        <section className="rd-card" aria-labelledby="create-account-heading">
          <div className="rd-card-head">
            <div>
              <h2 id="create-account-heading">Create staff account</h2>
              <p>Assign an initial role and at least one campus.</p>
            </div>
          </div>
          <form className="rd-card-body" onSubmit={create}>
            <fieldset disabled={busy || reference.loading} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'grid', gap: 12 }}>
              {[
                ['username', 'Username', 'text', 100],
                ['fullName', 'Full name', 'text', 250],
                ['email', 'Email', 'email', 254],
                ['password', 'Initial password', 'password', 72],
              ].map(([key, label, type, max]) => (
                <label key={key} className="rd-field" htmlFor={`staff-${key}`}>
                  {label}
                  <input
                    id={`staff-${key}`}
                    required
                    type={type}
                    maxLength={max}
                    minLength={key === 'password' ? 12 : undefined}
                    autoComplete={key === 'password' ? 'new-password' : key === 'username' ? 'off' : undefined}
                    pattern={key === 'username' ? '[A-Za-z0-9._-]+' : undefined}
                    value={form[key]}
                    onChange={change(key)}
                  />
                </label>
              ))}
              <p className="field-help" style={{ margin: 0, fontSize: 12 }}>
                Choose a unique password of 12–72 bytes. Passwords are stored as hashes and cannot be viewed here.
              </p>

              <label className="rd-field" htmlFor="staff-role">
                Staff role
                <select id="staff-role" required value={form.role} onChange={change('role')}>
                  {reference.data?.roles.map(role => (
                    <option key={role.code} value={role.code}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </label>

              <fieldset className="rd-checkbox-group">
                <legend>Campus access</legend>
                {reference.data?.campuses.map(campus => (
                  <label key={campus.id} className="rd-checkbox-item">
                    <input
                      type="checkbox"
                      checked={form.campusIds.includes(campus.id)}
                      onChange={event =>
                        setForm({
                          ...form,
                          campusIds: event.target.checked
                            ? [...form.campusIds, campus.id]
                            : form.campusIds.filter(id => id !== campus.id),
                        })
                      }
                    />
                    <span>{campus.name}</span>
                  </label>
                ))}
              </fieldset>

              <Button type="submit" variant="primary" disabled={busy || !form.campusIds.length}>
                {busy ? 'Saving…' : 'Create staff account'}
              </Button>
            </fieldset>
          </form>
        </section>

        <section className="rd-card" aria-labelledby="directory-heading">
          <div className="rd-card-head">
            <div>
              <h2 id="directory-heading">Staff directory</h2>
              <p>Filter by status or role, then open an account in the drawer to edit or recover access.</p>
            </div>
            <StatusChip tone="info">{directory.data?.total ?? 0} total</StatusChip>
          </div>

          <div className="rd-card-body">
            <div className="rd-bar" style={{ padding: 12 }}>
              <label className="rd-field" htmlFor="staff-search" style={{ flex: '1 1 200px' }}>
                Search staff
                <input
                  id="staff-search"
                  type="search"
                  maxLength={150}
                  placeholder="Username, name, or email"
                  value={search}
                  onChange={event => {
                    setSearch(event.target.value);
                    setPage(0);
                  }}
                />
              </label>

              <label className="rd-field" htmlFor="staff-role-filter" style={{ minWidth: 160 }}>
                Role filter
                <select
                  id="staff-role-filter"
                  aria-label="Filter by role"
                  value={roleFilter}
                  onChange={event => setRoleFilter(event.target.value)}
                >
                  <option value="">All roles</option>
                  {reference.data?.roles.map(role => (
                    <option key={role.code} value={role.code}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="rd-chip-row" role="group" aria-label="Status filters">
                <FilterChip selected={statusFilter === 'all'} count={items.length} onClick={() => setStatusFilter('all')}>
                  All
                </FilterChip>
                <FilterChip selected={statusFilter === 'active'} count={activeCount} onClick={() => setStatusFilter('active')}>
                  Active
                </FilterChip>
                <FilterChip selected={statusFilter === 'inactive'} count={inactiveCount} onClick={() => setStatusFilter('inactive')}>
                  Inactive
                </FilterChip>
              </div>
            </div>

            <Failure error={directory.error} reload={directory.reload} />
            {directory.loading && <p role="status">Loading staff accounts…</p>}

            <div className="rd-table-wrap">
              <table className="rd-table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Role / campus</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map(account => (
                    <tr key={account.id}>
                      <td>
                        <span className="rd-primary">{account.fullName}</span>
                        <span className="rd-sub">@{account.username}</span>
                        <span className="rd-sub">{account.email}</span>
                      </td>
                      <td>
                        <div className="rd-chip-row">
                          {account.grants.map((grant, index) => (
                            <StatusChip key={index} tone="neutral">
                              {reference.data?.roles.find(role => role.code === grant.role)?.name ?? grant.role} ·{' '}
                              {grant.campus}
                            </StatusChip>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="rd-chip-row">
                          <StatusChip tone={account.active ? 'success' : 'blocked'}>
                            {account.active ? 'Active' : 'Inactive'}
                          </StatusChip>
                          {account.passwordChangeRequired && (
                            <StatusChip tone="attention">Password change required</StatusChip>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="rd-actions">
                          <Button
                            variant="secondary"
                            disabled={busy || account.id === user?.userId}
                            onClick={() => setEditing({ account, mode: 'edit' })}
                          >
                            Edit {account.username}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={busy || account.id === user?.userId}
                            onClick={() => setEditing({ account, mode: 'reset' })}
                          >
                            Recover {account.username}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={busy || account.id === user?.userId}
                            onClick={() => toggleStatus(account)}
                          >
                            {account.active ? 'Deactivate' : 'Activate'} {account.username}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {!directory.loading && visibleItems.length === 0 && <p>No matching staff accounts.</p>}
            <Pager page={page} total={directory.data?.total ?? 0} onChange={setPage} disabled={directory.loading} />
          </div>
        </section>
      </div>

      <p className="field-help" style={{ margin: 0, fontSize: 13 }}>
        Use Account Security for your own password. Recovery is administrator-mediated after identity verification; no
        email reset service is configured.
      </p>

      {editing && reference.data && (
        <AccountEditorDrawer
          key={`${editing.account.id}-${editing.mode}`}
          account={editing.account}
          mode={editing.mode}
          reference={reference.data}
          onClose={() => setEditing(null)}
          onSaved={message => {
            setNotice(message);
            setEditing(null);
            directory.reload();
          }}
        />
      )}
    </div>
  );
}
