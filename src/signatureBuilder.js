/**
 * Email-safe HTML signature generator (Outlook, Gmail, Apple Mail, Thunderbird).
 * Uses presentation tables and inline styles so layouts survive strict mail clients.
 */

export const SIGNATURE_LAYOUTS = [
  { id: 'classic', labelKey: 'sigLayoutClassic' },
  { id: 'modern', labelKey: 'sigLayoutModern' },
  { id: 'accent', labelKey: 'sigLayoutAccent' },
  { id: 'minimal', labelKey: 'sigLayoutMinimal' },
];

export const DEFAULT_BUILDER = {
  layout: 'classic',
  direction: 'ltr',
  accentColor: '#017B66',
  fullName: '',
  jobTitle: '',
  company: '',
  tagline: '',
  email: '',
  phone: '',
  whatsapp: '',
  website: '',
  address: '',
  linkedin: '',
  twitter: '',
  instagram: '',
  disclaimer: '',
  logo: '',
  logoSize: 64,
  logoShape: 'rounded', // 'rounded' | 'circle' | 'square'
};

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

function safeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || '').trim()) ? String(value).trim() : '#017B66';
}

function safeLogo(src) {
  const s = String(src || '').trim();
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(s)) return s;
  if (/^https:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return '';
}

function cleanWebUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /^(javascript|data|vbscript):/i.test(s)) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function displayWebUrl(raw) {
  return String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function cleanTelHref(raw) {
  const cleaned = String(raw || '').replace(/[^+\d]/g, '');
  return cleaned ? `tel:${cleaned}` : '';
}

function cleanWhatsAppHref(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits ? `https://wa.me/${digits}` : '';
}

function logoRadius(shape) {
  if (shape === 'circle') return '50%';
  if (shape === 'rounded') return '8px';
  return '0';
}

function renderLogoImg(logo, size, shape, alt) {
  if (!logo) return '';
  const px = Math.max(28, Math.min(160, Number(size) || 64));
  const radius = logoRadius(shape);
  const dimStyle = shape === 'circle'
    ? `width:${px}px;height:${px}px;object-fit:cover;`
    : `width:${px}px;height:auto;max-height:${Math.round(px * 1.4)}px;object-fit:contain;`;
  return `<img src="${esc(logo)}" width="${px}" alt="${esc(alt || 'Logo')}" style="display:block;border:0;outline:none;border-radius:${radius};${dimStyle}">`;
}

function socialLinksHtml(data, accent) {
  const items = [];
  const add = (label, raw) => {
    const href = cleanWebUrl(raw);
    if (!href) return;
    items.push(
      `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="color:${accent};text-decoration:none;font-size:12px;font-weight:600;">${esc(label)}</a>`,
    );
  };
  add('LinkedIn', data.linkedin);
  add('X', data.twitter);
  add('Instagram', data.instagram);
  if (!items.length) return '';
  return `<div style="margin-top:8px;">${items.join('<span style="color:#9aa5b1;padding:0 6px;">·</span>')}</div>`;
}

function contactRowsHtml(data, accent, labels) {
  const rows = [];
  const linkStyle = 'color:inherit;text-decoration:none;';
  const labelStyle = `color:${accent};font-weight:700;`;
  const push = (label, htmlVal) => {
    rows.push(`<div style="margin:2px 0;font-size:12.5px;line-height:1.5;"><span style="${labelStyle}">${esc(label)}</span>&nbsp; ${htmlVal}</div>`);
  };
  if (data.email?.trim()) {
    const email = data.email.trim();
    push(labels.email, `<a href="mailto:${esc(email)}" dir="ltr" style="${linkStyle}">${esc(email)}</a>`);
  }
  if (data.phone?.trim()) {
    const href = cleanTelHref(data.phone);
    push(labels.phone, href
      ? `<a href="${esc(href)}" dir="ltr" style="${linkStyle}">${esc(data.phone.trim())}</a>`
      : `<span dir="ltr">${esc(data.phone.trim())}</span>`);
  }
  if (data.whatsapp?.trim()) {
    const href = cleanWhatsAppHref(data.whatsapp);
    push(labels.whatsapp, href
      ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" dir="ltr" style="${linkStyle}">${esc(data.whatsapp.trim())}</a>`
      : `<span dir="ltr">${esc(data.whatsapp.trim())}</span>`);
  }
  if (data.website?.trim()) {
    const href = cleanWebUrl(data.website);
    if (href) push(labels.website, `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" dir="ltr" style="${linkStyle}">${esc(displayWebUrl(data.website))}</a>`);
  }
  if (data.address?.trim()) {
    push(labels.address, `<span>${esc(data.address.trim())}</span>`);
  }
  return rows.join('');
}

function inlineContactsHtml(data, accent) {
  const parts = [];
  const linkStyle = `color:${accent};text-decoration:none;`;
  if (data.email?.trim()) {
    const email = data.email.trim();
    parts.push(`<a href="mailto:${esc(email)}" dir="ltr" style="${linkStyle}">${esc(email)}</a>`);
  }
  if (data.phone?.trim()) {
    const href = cleanTelHref(data.phone);
    parts.push(href
      ? `<a href="${esc(href)}" dir="ltr" style="color:inherit;text-decoration:none;">${esc(data.phone.trim())}</a>`
      : `<span dir="ltr">${esc(data.phone.trim())}</span>`);
  }
  if (data.whatsapp?.trim()) {
    const href = cleanWhatsAppHref(data.whatsapp);
    if (href) parts.push(`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" dir="ltr" style="color:inherit;text-decoration:none;">WhatsApp: ${esc(data.whatsapp.trim())}</a>`);
  }
  if (data.website?.trim()) {
    const href = cleanWebUrl(data.website);
    if (href) parts.push(`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" dir="ltr" style="${linkStyle}">${esc(displayWebUrl(data.website))}</a>`);
  }
  if (data.address?.trim()) {
    parts.push(`<span style="color:#5f6b73;">${esc(data.address.trim())}</span>`);
  }
  return parts.join('<span style="color:#b0b8c2;padding:0 6px;">|</span>');
}

function disclaimerHtml(text) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  return `<div style="margin-top:10px;padding-top:8px;border-top:1px solid #e5e7eb;font-size:11px;line-height:1.45;color:#7b8794;">${esc(clean)}</div>`;
}

export function buildSignatureHtml(input = {}) {
  const data = { ...DEFAULT_BUILDER, ...input };
  const dir = data.direction === 'rtl' ? 'rtl' : 'ltr';
  const align = dir === 'rtl' ? 'right' : 'left';
  const accent = safeColor(data.accentColor);
  const logo = safeLogo(data.logo);
  const labels = dir === 'rtl'
    ? { email: 'البريد:', phone: 'الهاتف:', whatsapp: 'واتساب:', website: 'الموقع:', address: 'العنوان:' }
    : { email: 'Email', phone: 'Phone', whatsapp: 'WhatsApp', website: 'Web', address: 'Address' };

  const hasContent = Boolean(
    logo || data.fullName?.trim() || data.jobTitle?.trim() || data.company?.trim() || data.tagline?.trim()
    || data.email?.trim() || data.phone?.trim() || data.whatsapp?.trim() || data.website?.trim()
    || data.address?.trim() || data.linkedin?.trim() || data.twitter?.trim() || data.instagram?.trim()
    || data.disclaimer?.trim(),
  );
  if (!hasContent) return '';

  const nameLine = data.fullName?.trim()
    ? `<div style="font-size:16px;font-weight:700;color:inherit;line-height:1.3;">${esc(data.fullName.trim())}</div>`
    : '';
  const roleParts = [data.jobTitle?.trim(), data.company?.trim()].filter(Boolean);
  const roleLine = roleParts.length
    ? `<div style="font-size:13px;color:#64748b;margin-top:2px;">${esc(roleParts.join(' · '))}</div>`
    : '';
  const taglineLine = data.tagline?.trim()
    ? `<div style="font-size:12px;color:#64748b;margin-top:2px;">${esc(data.tagline.trim())}</div>`
    : '';
  const socials = socialLinksHtml(data, accent);
  const disclaimer = disclaimerHtml(data.disclaimer);
  const baseTable = `role="presentation" cellpadding="0" cellspacing="0" border="0" dir="${dir}" data-signature-card="true" style="border-collapse:collapse;font-family:Segoe UI,Tahoma,Arial,sans-serif;font-size:13px;line-height:1.5;color:inherit;max-width:560px;text-align:${align};direction:${dir};"`;

  // 1. Classic Brand Header (Logo + Brand at top, accent divider, clean contact list)
  if (data.layout === 'classic') {
    const brandTitle = data.company?.trim() || data.fullName?.trim() || '';
    const brandSub = data.tagline?.trim() || [data.fullName?.trim() && data.company?.trim() ? data.fullName.trim() : '', data.jobTitle?.trim()].filter(Boolean).join(' · ');
    const padSide = dir === 'rtl' ? 'padding-left:14px;' : 'padding-right:14px;';
    const headerRow = (logo || brandTitle || brandSub)
      ? `<tr><td style="padding-bottom:10px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>`
        + (logo ? `<td valign="middle" style="${padSide}">${renderLogoImg(logo, data.logoSize, data.logoShape, brandTitle)}</td>` : '')
        + `<td valign="middle">`
        + (brandTitle ? `<div style="font-size:19px;font-weight:700;color:${accent};line-height:1.25;">${esc(brandTitle)}</div>` : '')
        + (brandSub ? `<div style="font-size:12.5px;color:#5f6b73;margin-top:2px;">${esc(brandSub)}</div>` : '')
        + `</td></tr></table></td></tr>`
      : '';
    const dividerRow = `<tr><td style="padding-bottom:10px;"><div style="height:2px;width:100%;max-width:340px;background:${accent};border-radius:2px;"></div></td></tr>`;
    const bodyRow = `<tr><td>${contactRowsHtml(data, accent, labels)}${socials}${disclaimer}</td></tr>`;
    return `<table ${baseTable}>${headerRow}${dividerRow}${bodyRow}</table>`;
  }

  // 2. Modern Split (Logo on start side, vertical brand divider, info on opposite side)
  if (data.layout === 'modern') {
    const padLogo = dir === 'rtl' ? 'padding-left:16px;' : 'padding-right:16px;';
    const borderInfo = dir === 'rtl'
      ? `border-right:3px solid ${accent};padding-right:16px;`
      : `border-left:3px solid ${accent};padding-left:16px;`;
    const logoCell = logo
      ? `<td valign="top" style="${padLogo}">${renderLogoImg(logo, data.logoSize, data.logoShape, data.company || data.fullName)}</td>`
      : '';
    const infoCell = `<td valign="top" style="${borderInfo}">${nameLine}${roleLine}${taglineLine}<div style="margin-top:8px;">${contactRowsHtml(data, accent, labels)}</div>${socials}</td>`;
    const discRow = disclaimer ? `<tr><td colspan="${logo ? 2 : 1}">${disclaimer}</td></tr>` : '';
    return `<table ${baseTable}><tr>${logoCell}${infoCell}</tr>${discRow}</table>`;
  }

  // 3. Accent Bar (Compact side accent bar with clean inline contacts)
  if (data.layout === 'accent') {
    const barStyle = dir === 'rtl'
      ? `border-right:4px solid ${accent};padding-right:14px;`
      : `border-left:4px solid ${accent};padding-left:14px;`;
    const logoHtml = logo ? `<div style="margin-bottom:8px;">${renderLogoImg(logo, Math.min(data.logoSize || 48, 84), data.logoShape, data.company || data.fullName)}</div>` : '';
    const contacts = inlineContactsHtml(data, accent);
    return `<table ${baseTable}><tr><td style="${barStyle}">${logoHtml}${nameLine}${roleLine}${taglineLine}${contacts ? `<div style="margin-top:7px;font-size:12.5px;">${contacts}</div>` : ''}${socials}${disclaimer}</td></tr></table>`;
  }

  // 4. Minimal Compact (Lightweight reply-friendly signature)
  const contacts = inlineContactsHtml(data, accent);
  const minimalLogo = logo ? `<td valign="middle" style="${dir === 'rtl' ? 'padding-left:12px;' : 'padding-right:12px;'}">${renderLogoImg(logo, Math.min(data.logoSize || 44, 64), data.logoShape, data.company || data.fullName)}</td>` : '';
  return `<table ${baseTable}><tr>${minimalLogo}<td valign="middle">${nameLine}${roleLine}${taglineLine}${contacts ? `<div style="margin-top:4px;font-size:12px;">${contacts}</div>` : ''}${socials}</td></tr>${disclaimer ? `<tr><td colspan="${logo ? 2 : 1}">${disclaimer}</td></tr>` : ''}</table>`;
}

export function isRichLayoutSignature(html) {
  const s = String(html || '');
  return /<(table|hr)\b|data-signature-card|style\s*=|cellpadding|cellspacing|border-left|border-right/i.test(s);
}
