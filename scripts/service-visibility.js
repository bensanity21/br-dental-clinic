// Keep obvious test entries out of public and patient-facing service lists.
// The catalog remains available to staff for review and cleanup.
export function isPatientVisibleService(service) {
  const name = String(service?.service_name || '').trim().replace(/\s+/g, ' ');
  return !/^(?:test(?:\s*(?:service|\d+))?|try)$/i.test(name);
}
