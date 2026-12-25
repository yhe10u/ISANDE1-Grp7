// ICI2-119: In-app notification bell and inbox popover in the shared AppShell top bar.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Icon } from '../ui/icons.jsx';
import { StatusChip } from '../ui/components.jsx';
import {
  loadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './notificationsApi.js';
import './notifications.css';

const EVENT_META = {
  missing_requirement: { label: 'Missing requirement', tone: 'blocked' },
  approval: { label: 'Approval', tone: 'success' },
  application_correction: { label: 'Correction', tone: 'info' },
  grade_deadline: { label: 'Grade deadline', tone: 'attention' },
};

/** Returned grades travel as an approval event, but they are not good news. */
const REFERENCE_META = { grade_returns: { label: 'Grades returned', tone: 'attention' } };

const EMAIL_META = {
  sent: 'Email sent',
  logged: 'Email queued',
  failed: 'Email retry needed',
};

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [items, setItems] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [markingAll, setMarkingAll] = useState(false);

  const root = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();

  const refresh = useCallback(async ({ silent = false, onlyUnread = unreadOnly } = {}) => {
    if (!silent) {
      setLoading(true);
      setError('');
    }
    try {
      const data = await loadNotifications({ unreadOnly: onlyUnread, page: 0, size: 20 });
      const nextItems = Array.isArray(data?.items) ? data.items : [];
      const nextUnread = Number.isFinite(Number(data?.unreadCount)) ? Number(data.unreadCount) : 0;
      setItems(nextItems);
      setUnreadCount(nextUnread);
    } catch (failure) {
      if (!silent) {
        setError(failure?.message || 'Notifications could not be loaded.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [unreadOnly]);

  // Quietly load the unread badge count on mount so the bell stays current without interrupting rendering.
  useEffect(() => {
    refresh({ silent: true, onlyUnread: false });
  }, [refresh]);

  useEffect(() => {
    if (!open) return undefined;
    refresh({ silent: false, onlyUnread: unreadOnly });
    const onPointer = event => {
      if (root.current && !root.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKey = event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, unreadOnly, refresh]);

  async function handleReadOne(id) {
    setBusyId(id);
    setError('');
    try {
      const reply = await markNotificationRead(id);
      setItems(current =>
        unreadOnly
          ? current.filter(item => item.id !== id)
          : current.map(item => (item.id === id ? { ...item, read: true } : item))
      );
      if (Number.isFinite(Number(reply?.unreadCount))) {
        setUnreadCount(Number(reply.unreadCount));
      } else {
        setUnreadCount(count => Math.max(0, count - 1));
      }
    } catch (failure) {
      setError(failure?.message || 'Could not update notification.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReadAll() {
    setMarkingAll(true);
    setError('');
    try {
      await markAllNotificationsRead();
      setItems(current => (unreadOnly ? [] : current.map(item => ({ ...item, read: true }))));
      setUnreadCount(0);
    } catch (failure) {
      setError(failure?.message || 'Could not mark all notifications as read.');
    } finally {
      setMarkingAll(false);
    }
  }

  const label = unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications';

  return (
    <div className="notif-wrap" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="notif-trigger"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
      >
        <Icon name="bell" size={18} />
        {unreadCount > 0 && (
          <span className="notif-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <section id={panelId} className="notif-panel" role="region" aria-label="Notifications inbox">
          <header className="notif-head">
            <div>
              <h2>Notifications</h2>
              <p className="notif-sub">Missing requirements, approvals, and grade deadlines</p>
            </div>
            <button
              type="button"
              className="notif-link-btn"
              disabled={markingAll || unreadCount === 0}
              onClick={handleReadAll}
            >
              {markingAll ? 'Updating…' : 'Mark all read'}
            </button>
          </header>

          <div className="notif-filters" role="group" aria-label="Filter notifications">
            <button
              type="button"
              className={!unreadOnly ? 'notif-tab is-active' : 'notif-tab'}
              aria-pressed={!unreadOnly}
              onClick={() => setUnreadOnly(false)}
            >
              All
            </button>
            <button
              type="button"
              className={unreadOnly ? 'notif-tab is-active' : 'notif-tab'}
              aria-pressed={unreadOnly}
              onClick={() => setUnreadOnly(true)}
            >
              Unread {unreadCount > 0 ? `(${unreadCount})` : ''}
            </button>
          </div>

          {error && (
            <p className="notif-error" role="alert">
              {error}
            </p>
          )}
          {loading && items.length === 0 && (
            <p className="notif-status" role="status">
              Loading notifications…
            </p>
          )}
          {!loading && !error && items.length === 0 && (
            <div className="notif-empty">
              <strong>You&apos;re all caught up</strong>
              <p>
                {unreadOnly
                  ? 'No unread notifications right now.'
                  : 'Alerts for missing requirements, approvals, and grade deadlines appear here.'}
              </p>
            </div>
          )}

          {items.length > 0 && (
            <ul className="notif-list">
              {items.map(item => {
                const meta = REFERENCE_META[item.referenceType] ?? EVENT_META[item.eventType] ?? { label: 'Alert', tone: 'info' };
                const emailLabel = EMAIL_META[item.emailStatus];
                return (
                  <li key={item.id} className={item.read ? 'notif-item' : 'notif-item is-unread'}>
                    <div className="notif-item-top">
                      <StatusChip tone={meta.tone}>{meta.label}</StatusChip>
                      {emailLabel && <span className="notif-email-tag">{emailLabel}</span>}
                      <span className="notif-time">{formatTime(item.createdAt)}</span>
                    </div>
                    <strong className="notif-title">{item.title}</strong>
                    <p className="notif-msg">{item.message}</p>
                    <div className="notif-item-actions">
                      {item.link && (
                        <Link
                          className="notif-link-btn"
                          to={item.link}
                          onClick={() => {
                            if (!item.read) handleReadOne(item.id);
                            setOpen(false);
                          }}
                        >
                          Open
                        </Link>
                      )}
                      {!item.read && (
                        <button
                          type="button"
                          className="notif-link-btn"
                          disabled={busyId === item.id}
                          onClick={() => handleReadOne(item.id)}
                        >
                          {busyId === item.id ? 'Saving…' : 'Mark read'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
