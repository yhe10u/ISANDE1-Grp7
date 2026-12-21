import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import NotificationBell from '../notifications/NotificationBell.jsx';
import { apiRequest } from '../api.js';

vi.mock('../api.js', () => ({ apiRequest: vi.fn() }));

const sampleItems = [
  {
    id: 1,
    eventType: 'missing_requirement',
    title: 'Missing requirement: PSA Birth Certificate',
    message: 'Ana Santos (APP-10) has PSA Birth Certificate marked missing.',
    link: '/enrollment/requirements?applicationId=10',
    read: false,
    emailStatus: 'logged',
    createdAt: '2026-12-06T08:00:00Z',
  },
  {
    id: 2,
    eventType: 'approval',
    title: 'Subject grades approved: STEM11 (Q1)',
    message: 'Submitted grades for General Mathematics in STEM 11-A (Q1) were approved.',
    link: '/academic/grade-entry',
    read: false,
    emailStatus: 'sent',
    createdAt: '2026-12-06T09:00:00Z',
  },
  {
    id: 3,
    eventType: 'grade_deadline',
    title: 'Grade submission deadline: STEM 11-A (Q1)',
    message: 'Grade submission deadline is set to 2026-12-10.',
    link: '/academic/grade-entry',
    read: true,
    emailStatus: 'sent',
    createdAt: '2026-12-05T09:00:00Z',
  },
];

let store;

beforeEach(() => {
  store = sampleItems.map(item => ({ ...item }));
  apiRequest.mockImplementation(async (path, options = {}) => {
    if (path.startsWith('/api/notifications?')) {
      const unreadOnly = path.includes('unreadOnly=true');
      const unreadCount = store.filter(item => !item.read).length;
      const items = unreadOnly ? store.filter(item => !item.read) : store;
      return { items, total: items.length, unreadCount, page: 0, size: 20 };
    }
    if (path === '/api/notifications/1/read' && options.method === 'POST') {
      store = store.map(item => (item.id === 1 ? { ...item, read: true } : item));
      return { id: 1, read: true, unreadCount: store.filter(item => !item.read).length };
    }
    if (path === '/api/notifications/read-all' && options.method === 'POST') {
      store = store.map(item => ({ ...item, read: true }));
      return { updated: 1, unreadCount: 0 };
    }
    throw new Error(`Unexpected ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('NotificationBell inbox (ICI2-119)', () => {
  it('shows unread count, lists missing requirement, approval, and deadline alerts, and marks items read', async () => {
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    );

    const bell = await screen.findByRole('button', { name: 'Notifications (2 unread)' });
    fireEvent.click(bell);

    const inbox = await screen.findByRole('region', { name: 'Notifications inbox' });
    expect(within(inbox).getByText('Missing requirement: PSA Birth Certificate')).toBeInTheDocument();
    expect(within(inbox).getByText('Subject grades approved: STEM11 (Q1)')).toBeInTheDocument();
    expect(within(inbox).getByText('Grade submission deadline: STEM 11-A (Q1)')).toBeInTheDocument();
    expect(within(inbox).getByText('Email queued')).toBeInTheDocument();
    expect(within(inbox).getAllByText('Email sent').length).toBeGreaterThanOrEqual(1);

    // Mark single alert as read
    const firstItem = within(inbox).getByText('Missing requirement: PSA Birth Certificate').closest('li');
    fireEvent.click(within(firstItem).getByRole('button', { name: 'Mark read' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/notifications/1/read', { method: 'POST' }));
    expect(screen.getByRole('button', { name: 'Notifications (1 unread)' })).toBeInTheDocument();

    // Filter to unread only
    fireEvent.click(within(inbox).getByRole('button', { name: /Unread/ }));
    await waitFor(() => expect(within(inbox).queryByText('Missing requirement: PSA Birth Certificate')).not.toBeInTheDocument());
    expect(within(inbox).getByText('Subject grades approved: STEM11 (Q1)')).toBeInTheDocument();

    // Mark all read
    fireEvent.click(within(inbox).getByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/notifications/read-all', { method: 'POST' }));
    expect(await within(inbox).findByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();

    // Escape closes and returns focus to bell
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Notifications inbox' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notifications' })).toHaveFocus();
  });
});
