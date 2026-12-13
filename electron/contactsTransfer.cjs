/**
 * Contacts CSV & vCard (.vcf) import/export utilities.
 * Zero external dependencies; handles UTF-8 BOM, Arabic Excel compatibility,
 * Google Contacts / Outlook CSV headers, and vCard 3.0/4.0.
 */

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '');
}

/** Parse RFC 4180 CSV into an array of row arrays. */
function parseCsvRows(input) {
  const text = stripBom(input);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === ';') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function normHeader(h) {
  return String(h || '').toLowerCase().replace(/[\s_-]+/g, '').trim();
}

function findCol(headers, candidates) {
  const normed = headers.map(normHeader);
  for (const cand of candidates) {
    const idx = normed.findIndex((h) => h === cand || h.includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseCsvContacts(text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return [];

  // Detect whether row 0 is a header row or raw data (e.g. a plain list of emails).
  const firstRowHasEmail = rows[0].some((cell) => EMAIL_RE.test(cell));
  if (firstRowHasEmail) {
    const out = [];
    for (const r of rows) {
      const email = r.find((cell) => EMAIL_RE.test(cell));
      if (!email) continue;
      const name = r.find((cell) => cell && cell !== email) || '';
      out.push({ name, email: email.toLowerCase(), company: '', phone: '', notes: '' });
    }
    return out;
  }

  const headers = rows[0];
  const emailCol = findCol(headers, ['email1value', 'emailaddress', 'email', 'mail', 'البريدالالكتروني', 'البريد', 'الايميل']);
  const fullNameCol = findCol(headers, ['fullname', 'displayname', 'name', 'الاسمالكامل', 'الاسم']);
  const firstCol = findCol(headers, ['firstname', 'givenname', 'الاسمالاول']);
  const lastCol = findCol(headers, ['lastname', 'familyname', 'اسمالعائلة']);
  const companyCol = findCol(headers, ['organizationname', 'organization1name', 'organization', 'company', 'الشركة', 'المؤسسة']);
  const phoneCol = findCol(headers, ['phone1value', 'mobilephone', 'phone', 'telephone', 'whatsapp', 'الهاتف', 'الجوال', 'واتساب']);
  const notesCol = findCol(headers, ['notes', 'note', 'ملاحظات']);

  const out = [];
  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    let email = emailCol >= 0 ? (r[emailCol] || '') : '';
    if (!EMAIL_RE.test(email)) {
      email = r.find((cell) => EMAIL_RE.test(cell)) || '';
    }
    if (!EMAIL_RE.test(email)) continue;

    let name = fullNameCol >= 0 ? (r[fullNameCol] || '') : '';
    if (!name && (firstCol >= 0 || lastCol >= 0)) {
      name = [firstCol >= 0 ? r[firstCol] : '', lastCol >= 0 ? r[lastCol] : ''].filter(Boolean).join(' ').trim();
    }
    out.push({
      name: String(name || '').slice(0, 120),
      email: email.toLowerCase().trim(),
      company: companyCol >= 0 ? String(r[companyCol] || '').slice(0, 120) : '',
      phone: phoneCol >= 0 ? String(r[phoneCol] || '').slice(0, 60) : '',
      notes: notesCol >= 0 ? String(r[notesCol] || '').slice(0, 500) : '',
    });
  }
  return out;
}

function decodeQuotedPrintable(value) {
  const joined = String(value || '').replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i += 1) {
    if (joined[i] === '=' && /^[0-9a-f]{2}$/i.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function unescapeVcard(value) {
  return String(value || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseVcardContacts(input) {
  const unfolded = stripBom(input).replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
  const cards = unfolded.split(/BEGIN:VCARD/i).slice(1);
  const out = [];

  for (const card of cards) {
    const body = card.split(/END:VCARD/i)[0] || '';
    const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
    let name = '';
    let fallbackName = '';
    let email = '';
    let company = '';
    let phone = '';
    let notes = '';

    for (const line of lines) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const rawKey = line.slice(0, colon);
      let val = line.slice(colon + 1);
      const isQp = /ENCODING=QUOTED-PRINTABLE/i.test(rawKey);
      if (isQp) val = decodeQuotedPrintable(val);
      val = unescapeVcard(val);
      const prop = rawKey.split(';')[0].replace(/^[^.]+\./, '').toUpperCase();

      if (prop === 'FN' && !name) name = val;
      else if (prop === 'N' && !fallbackName) {
        const parts = val.split(';').map((p) => p.trim()).filter(Boolean);
        // N format: Last;First;Middle;Prefix;Suffix
        fallbackName = parts.length >= 2 ? `${parts[1]} ${parts[0]}`.trim() : (parts[0] || '');
      } else if (prop === 'EMAIL' && !email && EMAIL_RE.test(val)) {
        email = val.toLowerCase();
      } else if (prop === 'ORG' && !company) {
        company = val.split(';')[0].trim();
      } else if (prop === 'TEL' && !phone) {
        phone = val;
      } else if (prop === 'NOTE' && !notes) {
        notes = val;
      }
    }

    if (email) {
      out.push({
        name: (name || fallbackName).slice(0, 120),
        email,
        company: company.slice(0, 120),
        phone: phone.slice(0, 60),
        notes: notes.slice(0, 500),
      });
    }
  }
  return out;
}

function parseContactsFile(content, filename = '') {
  const lower = String(filename || '').toLowerCase();
  const text = stripBom(content);
  if (lower.endsWith('.vcf') || lower.endsWith('.vcard') || /BEGIN:VCARD/i.test(text)) {
    return parseVcardContacts(text);
  }
  return parseCsvContacts(text);
}

function csvCell(value) {
  let s = String(value ?? '').replace(/\r?\n/g, ' ');
  // Guard against spreadsheet formula injection (=, @) while keeping phone numbers (+971...) intact.
  if (/^[=@]/.test(s)) s = `'${s}`;
  if (/[",\n;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function exportCsvContacts(contacts = []) {
  const header = ['Name', 'Email', 'Company', 'Phone', 'Notes'].join(',');
  const lines = contacts.map((c) => [c.name, c.email, c.company, c.phone, c.notes].map(csvCell).join(','));
  // UTF-8 BOM ensures Arabic text displays cleanly when double-clicked in Excel.
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

function escVcard(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function exportVcardContacts(contacts = []) {
  return contacts.map((c) => {
    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${escVcard(c.name || c.email)}`,
      `EMAIL;TYPE=INTERNET:${escVcard(c.email)}`,
    ];
    if (c.company) lines.push(`ORG:${escVcard(c.company)}`);
    if (c.phone) lines.push(`TEL;TYPE=CELL:${escVcard(c.phone)}`);
    if (c.notes) lines.push(`NOTE:${escVcard(c.notes)}`);
    lines.push('END:VCARD');
    return lines.join('\r\n');
  }).join('\r\n');
}

/**
 * Render Mail Merge placeholders ({{name}}, {{firstName}}, {{email}}, {{company}}, {{phone}})
 * cleanly for both plain-text/subject and HTML bodies.
 */
function renderMergeTemplate(template, recipient = {}, { html = false } = {}) {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fullName = String(recipient.name || '').trim();
  const firstName = fullName.split(/\s+/)[0] || '';
  const map = {
    name: fullName,
    firstname: firstName,
    email: String(recipient.email || '').trim(),
    company: String(recipient.company || '').trim(),
    phone: String(recipient.phone || '').trim(),
  };
  return String(template || '').replace(/\{\{\s*(name|firstName|email|company|phone)\s*\}\}/gi, (_m, key) => {
    const value = map[key.toLowerCase()] || '';
    return html ? esc(value) : value;
  });
}

module.exports = {
  parseCsvContacts,
  parseVcardContacts,
  parseContactsFile,
  exportCsvContacts,
  exportVcardContacts,
  renderMergeTemplate,
};
