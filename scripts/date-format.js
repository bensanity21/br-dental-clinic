// Shared display formatting for dates and times stored in the clinic's local timezone.
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})(?:[ T](.+))?$/;

export function formatClinicDate(value) {
  const raw = String(value || '').trim();
  const match = DATE_ONLY.exec(raw.slice(0, 10));
  if (!match) return raw || '—';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(date.getTime())) return raw || '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
  }).format(date);
}

export function formatClinicTime(value) {
  const raw = String(value || '').trim().replace(/\s+/g, ' ');
  if (!raw) return '';
  const twelveHour = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i.exec(raw);
  if (twelveHour) {
    const hour = Number(twelveHour[1]);
    const minute = Number(twelveHour[2]);
    if (hour < 1 || hour > 12 || minute > 59) return raw;
    return (hour % 12 || 12) + ':' + String(minute).padStart(2, '0') + ' ' + twelveHour[3].toUpperCase();
  }
  const twentyFourHour = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(raw);
  if (!twentyFourHour) return raw;
  const hour = Number(twentyFourHour[1]);
  return (hour % 12 || 12) + ':' + twentyFourHour[2] + ' ' + (hour >= 12 ? 'PM' : 'AM');
}

export function formatClinicDateTime(dateValue, timeValue = '') {
  let date = String(dateValue || '').trim();
  let time = String(timeValue || '').trim();
  const combined = DATE_TIME.exec(date);
  if (combined) {
    date = combined[1];
    if (!time) time = combined[2] || '';
  }
  const dateText = formatClinicDate(date);
  const timeText = formatClinicTime(time);
  return dateText + (timeText ? ' · ' + timeText : '');
}
