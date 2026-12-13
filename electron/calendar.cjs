/**
 * RFC 5545 iCalendar (.ics) invitation parser and reply generator.
 * Pure Node.js with zero external dependencies.
 */

function unfoldIcs(raw) {
  return String(raw || '').replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
}

function unescapeText(value = '') {
  return String(value)
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function escapeText(value = '') {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function parseIcsDate(value, params = {}) {
  const clean = String(value || '').trim();
  if (!clean) return { iso: null, allDay: false };
  // All-day: YYYYMMDD
  const dateOnly = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly || String(params.VALUE || '').toUpperCase() === 'DATE') {
    if (!dateOnly) return { iso: null, allDay: true };
    const [, y, m, d] = dateOnly;
    return { iso: `${y}-${m}-${d}T00:00:00.000Z`, allDay: true };
  }
  // Date-time: YYYYMMDDTHHMMSS(Z)?
  const dt = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!dt) return { iso: null, allDay: false };
  const [, y, m, d, H, M, S, z] = dt;
  const iso = z
    ? `${y}-${m}-${d}T${H}:${M}:${S}.000Z`
    : new Date(Number(y), Number(m) - 1, Number(d), Number(H), Number(M), Number(S)).toISOString();
  return { iso, allDay: false };
}

function parseParams(rawParams = '') {
  const params = {};
  for (const part of rawParams.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, '');
    params[key] = val;
  }
  return params;
}

function extractJoinUrl(location = '', description = '') {
  const text = `${location}\n${description}`;
  const match = text.match(/https:\/\/(?:[\w-]+\.)?(?:meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|zoom\.us|webex\.com)\/[^\s<>"')]+/i);
  return match ? match[0] : '';
}

/**
 * Parse the first VEVENT from an iCalendar string.
 * Returns null if the input does not contain a valid event.
 */
function parseInvite(rawIcs) {
  const text = unfoldIcs(rawIcs);
  if (!/BEGIN:VCALENDAR/i.test(text) || !/BEGIN:VEVENT/i.test(text)) return null;
  const lines = text.split(/\r?\n/);
  let method = 'REQUEST';
  let inEvent = false;
  let inNested = false;
  const event = {
    uid: '',
    summary: '',
    description: '',
    location: '',
    start: null,
    end: null,
    allDay: false,
    method: 'REQUEST',
    sequence: 0,
    organizer: null,
    attendees: [],
    joinUrl: '',
  };

  for (const line of lines) {
    if (!line) continue;
    const upper = line.toUpperCase();
    if (!inEvent && upper.startsWith('METHOD:')) {
      method = line.slice(7).trim().toUpperCase();
      continue;
    }
    if (upper === 'BEGIN:VEVENT') { inEvent = true; continue; }
    if (upper === 'END:VEVENT') break;
    if (!inEvent) continue;
    if (upper.startsWith('BEGIN:')) { inNested = true; continue; }
    if (upper.startsWith('END:')) { inNested = false; continue; }
    if (inNested) continue;

    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const left = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const semi = left.indexOf(';');
    const prop = (semi === -1 ? left : left.slice(0, semi)).trim().toUpperCase();
    const params = semi === -1 ? {} : parseParams(left.slice(semi + 1));

    if (prop === 'UID') event.uid = value.trim();
    else if (prop === 'SUMMARY') event.summary = unescapeText(value);
    else if (prop === 'DESCRIPTION') event.description = unescapeText(value).slice(0, 2000);
    else if (prop === 'LOCATION') event.location = unescapeText(value);
    else if (prop === 'SEQUENCE') event.sequence = Number.parseInt(value, 10) || 0;
    else if (prop === 'DTSTART') {
      const parsed = parseIcsDate(value, params);
      event.start = parsed.iso;
      event.allDay = parsed.allDay;
    } else if (prop === 'DTEND') {
      const parsed = parseIcsDate(value, params);
      event.end = parsed.iso;
    } else if (prop === 'ORGANIZER') {
      const email = value.replace(/^mailto:/i, '').trim().toLowerCase();
      event.organizer = { name: params.CN || '', email };
    } else if (prop === 'ATTENDEE') {
      const email = value.replace(/^mailto:/i, '').trim().toLowerCase();
      if (email) {
        event.attendees.push({
          name: params.CN || '',
          email,
          status: (params.PARTSTAT || 'NEEDS-ACTION').toUpperCase(),
        });
      }
    }
  }

  event.method = method;
  event.joinUrl = extractJoinUrl(event.location, event.description);
  if (!event.uid && !event.summary && !event.start) return null;
  return event;
}

function toIcsUtc(iso) {
  const date = new Date(iso || Date.now());
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Build an RFC 5545 METHOD:REPLY iCalendar payload for an invite response.
 * status must be 'ACCEPTED', 'DECLINED', or 'TENTATIVE'.
 */
function buildInviteReply({ invite, attendeeEmail, attendeeName = '', status }) {
  const partstat = ['ACCEPTED', 'DECLINED', 'TENTATIVE'].includes(status) ? status : 'ACCEPTED';
  const now = toIcsUtc(Date.now());
  const start = invite.start ? toIcsUtc(invite.start) : now;
  const end = invite.end ? toIcsUtc(invite.end) : toIcsUtc(new Date(invite.start || Date.now()).getTime() + 3_600_000);
  const cn = attendeeName ? `;CN="${escapeText(attendeeName)}"` : '';
  const orgCn = invite.organizer?.name ? `;CN="${escapeText(invite.organizer.name)}"` : '';
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Emargy Mail//EN',
    'VERSION:2.0',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${invite.uid || `emargy-${Date.now()}`}`,
    `DTSTAMP:${now}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SEQUENCE:${invite.sequence || 0}`,
    `SUMMARY:${escapeText(invite.summary || 'Meeting')}`,
  ];
  if (invite.organizer?.email) lines.push(`ORGANIZER${orgCn}:mailto:${invite.organizer.email}`);
  lines.push(`ATTENDEE;PARTSTAT=${partstat}${cn}:mailto:${attendeeEmail}`);
  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return lines.join('\r\n');
}

module.exports = { parseInvite, buildInviteReply };
