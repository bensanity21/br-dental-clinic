// scripts/modules/notifications.js - notification badge, list, and polling.
import { api, showToast, escapeHtml } from '../portal-context.js?v=7';
import { formatClinicDateTime } from '../date-format.js?v=1';

function formatNotificationDateTime(value) {
  const raw = String(value || '').trim();
  return formatClinicDateTime(raw);
}

function formatNotificationMessage(value) {
  return String(value || '').replace(/\b(\d{4}-\d{2}-\d{2})(?:\s+(?:at\s+)?(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?))?/gi, (whole, date, time) =>
    formatNotificationDateTime(date + (time ? ' ' + time : ''))
  );
}

/**
 * @param {{ el: Record<string, HTMLElement|null> }} deps
 */
export function createNotifications({ el }) {
  let inFlight = false;
  let refreshQueued = false;
  const waitingRefreshes = [];
  let knownIds = null;
  let lastSnapshot = null;

  async function renderNotifications() {
    if (inFlight) {
      refreshQueued = true;
      return new Promise((resolve) => waitingRefreshes.push(resolve));
    }
    inFlight = true;
    try {
      do {
        refreshQueued = false;
        const res = await api.get('notifications/list.php', { headers: { 'X-Background-Poll': '1' } });
        if (!res.success) {
          if (refreshQueued) continue;
          break;
        }
        const notifications = Array.isArray(res.data.notifications) ? res.data.notifications : [];
        const unreadCount = Number(res.data.unread_count) || 0;
        const notifToggle = document.getElementById('btn-notif-toggle');
        if (el.notifCountBadge) {
          el.notifCountBadge.textContent = unreadCount;
          el.notifCountBadge.classList.toggle('hidden', unreadCount === 0);
        }
        if (notifToggle) notifToggle.setAttribute('aria-label', unreadCount ? 'Notifications, ' + unreadCount + ' unread' : 'Notifications');
        const markAllReadButton = document.getElementById('btn-mark-all-read');
        if (markAllReadButton) markAllReadButton.disabled = unreadCount === 0;

        if (knownIds === null) {
          knownIds = new Set(notifications.map((item) => String(item.id)));
        } else {
          const arriving = notifications.filter((item) => Number(item.is_read) === 0 && !knownIds.has(String(item.id)));
          if (arriving.length > 3) showToast('You have ' + arriving.length + ' new notifications.', 'info');
          else arriving.slice().reverse().forEach((item) => showToast('New notification: ' + formatNotificationMessage(item.message), 'info'));
          notifications.forEach((item) => knownIds.add(String(item.id)));
        }

        const snapshot = JSON.stringify(notifications.map((item) => [item.id, item.message, item.is_read, item.created_at]));
        if (lastSnapshot !== null && snapshot !== lastSnapshot) {
          document.dispatchEvent(new CustomEvent('brdentalclinic:notifications-updated'));
        }
        if (el.notifListContainer && snapshot !== lastSnapshot) {
          const previousScrollTop = el.notifListContainer.scrollTop;
          if (notifications.length === 0) {
            el.notifListContainer.innerHTML = '<li class="empty-list-text">No new notifications.</li>';
          } else {
            el.notifListContainer.innerHTML = notifications.map((n) => {
              const isUnread = Number(n.is_read) === 0;
              return '<li class="notification-item notif-item' + (isUnread ? ' is-unread' : '') + '">' +
                '<button type="button" class="notification-item-button" data-notification-id="' + Number(n.id) + '"' +
                (n.link_type && Number(n.link_id) > 0 ? ' data-link-type="' + escapeHtml(n.link_type) + '" data-link-id="' + Number(n.link_id) + '"' : '') + ' aria-label="Open notification: ' + escapeHtml(formatNotificationMessage(n.message)) + '">' +
                '<div class="notification-message-row"><div class="notification-message">' + escapeHtml(formatNotificationMessage(n.message)) + '</div>' +
                (isUnread ? '<span class="notification-unread-indicator"><span class="notification-unread-dot" aria-hidden="true"></span><span class="sr-only">Unread notification</span></span>' : '') + '</div>' +
                '<span class="notification-date">' + escapeHtml(formatNotificationDateTime(n.created_at)) + '</span>' +
                '</button>' +
                '</li>';
            }).join('');
          }
          el.notifListContainer.scrollTop = previousScrollTop;
          lastSnapshot = snapshot;
        }
      } while (refreshQueued);
    } finally {
      inFlight = false;
      waitingRefreshes.splice(0).forEach((resolve) => resolve());
    }
  }

  function startNotificationPolling() {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') renderNotifications();
    };
    window.setInterval(refreshWhenVisible, 10000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
  }

  return { renderNotifications, startNotificationPolling };
}
