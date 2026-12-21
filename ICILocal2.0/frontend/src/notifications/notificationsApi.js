import { apiRequest } from '../api.js';

export function loadNotifications({ unreadOnly = false, page = 0, size = 20 } = {}) {
  const params = new URLSearchParams({
    unreadOnly: String(Boolean(unreadOnly)),
    page: String(page),
    size: String(size),
  });
  return apiRequest(`/api/notifications?${params.toString()}`);
}

export function markNotificationRead(id) {
  return apiRequest(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
}

export function markAllNotificationsRead() {
  return apiRequest('/api/notifications/read-all', { method: 'POST' });
}
