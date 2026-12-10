// scripts/clinic-hours.js - The Clinic Hours card shared by the homepage and
// the dentists page. It turns the clinic's own settings ("Monday to Saturday",
// "8:00 AM - 5:00 PM") into one row per day, highlights today (clinic time,
// Asia/Manila) and mutes closed days. Nothing is invented: when the stored
// days cannot be read as weekdays, the card shows the stored text as-is.

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAY_TOKENS = {
  mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5,
  sat: 6, saturday: 6, sun: 7, sunday: 7,
};

/** Same reading as operatingDayNumbers() in includes/booking.php. */
export function operatingDayNumbers(text) {
  const normalized = String(text || '').trim().toLowerCase();
  if (!normalized) return null;
  const tokens = normalized.match(/[a-z]+|[-–—,;&]/gu) || [];
  if (!tokens.length || tokens.join('') !== normalized.replace(/\s+/gu, '')) return null;
  const days = new Set();
  let previous = null;
  let pending = null;
  let expectDay = true;
  for (const token of tokens) {
    if (DAY_TOKENS[token]) {
      if (!expectDay) return null;
      const day = DAY_TOKENS[token];
      if (pending === 'range' && previous !== null) {
        for (let n = previous; ; n = (n % 7) + 1) { days.add(n); if (n === day) break; }
      } else {
        days.add(day);
      }
      previous = day;
      pending = null;
      expectDay = false;
      continue;
    }
    if (expectDay || pending !== null) return null;
    if (token === 'to' || ['-', '–', '—'].includes(token)) pending = 'range';
    else if ([',', ';', '&'].includes(token)) pending = 'list';
    else return null;
    expectDay = true;
  }
  return !expectDay && days.size ? [...days] : null;
}

/** Today's ISO weekday (1 = Monday) in the clinic's time zone. */
function clinicWeekday() {
  try {
    const name = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'Asia/Manila' }).format(new Date());
    const index = DAY_NAMES.indexOf(name);
    if (index >= 0) return index + 1;
  } catch { /* fall back to the device clock */ }
  const local = new Date().getDay();
  return local === 0 ? 7 : local;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Fill one [data-clinic-hours] list from the clinic's settings. */
export function renderClinicHours(list, settings) {
  if (!list || !settings) return;
  const daysText = String(settings.operating_days || '').trim();
  const hoursText = String(settings.operating_hours || '').trim();
  if (!daysText && !hoursText) return;
  const open = operatingDayNumbers(daysText);
  const today = clinicWeekday();

  const rows = [];
  if (!open) {
    // Unreadable day text: show it exactly as the clinic entered it.
    const row = element('li', 'hours-row');
    row.append(element('span', 'hours-day', daysText || 'Opening hours'), element('span', 'hours-time', hoursText));
    rows.push(row);
  } else {
    DAY_NAMES.forEach((name, index) => {
      const day = index + 1;
      const isOpen = open.includes(day);
      const row = element('li', 'hours-row' + (isOpen ? '' : ' is-closed') + (day === today ? ' is-today' : ''));
      const dayCell = element('span', 'hours-day', name);
      if (day === today) {
        dayCell.append(element('span', 'hours-today-tag', 'Today'));
        row.setAttribute('aria-current', 'date');
      }
      row.append(dayCell, element('span', 'hours-time', isOpen ? hoursText : 'Closed'));
      rows.push(row);
    });
  }
  list.replaceChildren(...rows);
}

/** Render every Clinic Hours card on the page. */
export function renderAllClinicHours(settings) {
  document.querySelectorAll('[data-clinic-hours]').forEach((list) => renderClinicHours(list, settings));
}
