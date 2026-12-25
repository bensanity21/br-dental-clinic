// Small reusable accessible loading indicators for existing portal workflows.
export function setButtonLoading(button, label = 'Working…') {
  if (!button) return () => {};
  const priorText = button.textContent || '';
  const wasDisabled = button.disabled;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const spinner = document.createElement('span');
  spinner.className = 'loading-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  button.replaceChildren(spinner, text);
  return () => {
    button.textContent = priorText;
    button.disabled = wasDisabled;
    button.removeAttribute('aria-busy');
  };
}

/**
 * Loading state for a table body. The first load shows a note; later loads keep
 * the current rows on screen, so the table never blinks empty between clicks.
 */
export function setRowsLoading(tbody, columns, label = 'Loading…') {
  if (!tbody) return () => {};
  tbody.setAttribute('aria-busy', 'true');
  if (!tbody.querySelector('td:not(.empty-cell)')) {
    const cell = document.createElement('td');
    cell.colSpan = columns;
    cell.className = 'empty-cell loading-note';
    cell.textContent = label;
    const row = document.createElement('tr');
    row.append(cell);
    tbody.replaceChildren(row);
  }
  return () => tbody.removeAttribute('aria-busy');
}

export function setRegionLoading(region, label = 'Loading…') {
  if (!region) return;
  region.setAttribute('aria-busy', 'true');
  const status = document.createElement('span');
  status.className = 'loading-note';
  status.setAttribute('role', 'status');
  status.textContent = label;
  region.replaceChildren(status);
  return () => region.removeAttribute('aria-busy');
}
