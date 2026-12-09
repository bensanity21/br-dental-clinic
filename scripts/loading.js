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

export function setRegionLoading(region, label = 'Loading…') {
  if (!region) return;
  region.setAttribute('aria-busy', 'true');
  const status = document.createElement('span');
  status.className = 'loading-inline';
  status.setAttribute('role', 'status');
  const spinner = document.createElement('span');
  spinner.className = 'loading-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  status.append(spinner, text);
  region.replaceChildren(status);
  return () => region.removeAttribute('aria-busy');
}
