const WAIT = 3 * 24 * 60 * 60_000;

/** Not on the first days, never with a phone already paired, and never again once it was answered. */
export function tipIsDue({ status, saved, now }) {
  if (!status?.app || status.phones.length || saved === 'done') return false;
  return Number(saved) > 0 && now - Number(saved) >= WAIT;
}
