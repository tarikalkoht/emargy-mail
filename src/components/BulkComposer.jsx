import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Eye, FileSpreadsheet, LoaderCircle, Paperclip, Plus, Send, ShieldCheck, Trash2, Users, X,
} from 'lucide-react';
import RichEditor, { setSignature } from './RichEditor';
import Modal from './Modal';
import { classNames, formatSize, parseAddresses } from '../lib/format';

const api = window.emargy;
const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const MERGE_VARS = [
  ['{{name}}', 'bulkVarName'],
  ['{{firstName}}', 'bulkVarFirst'],
  ['{{company}}', 'bulkVarCompany'],
  ['{{email}}', 'bulkVarEmail'],
];
const DELAYS = [2, 3, 5, 10, 30];

function renderPreview(text, r) {
  if (!r) return text || '';
  const fullName = String(r.name || '').trim();
  const firstName = fullName.split(/\s+/)[0] || '';
  const map = { name: fullName, firstname: firstName, company: r.company || '', email: r.email || '', phone: r.phone || '' };
  return String(text || '').replace(/\{\{\s*(name|firstName|email|company|phone)\s*\}\}/gi, (_m, k) => map[k.toLowerCase()] || '');
}

function dedupeRecipients(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const email = String(item?.email || '').trim().toLowerCase();
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) || seen.has(email)) continue;
    seen.add(email);
    out.push({
      email,
      name: String(item?.name || '').trim(),
      company: String(item?.company || '').trim(),
      phone: String(item?.phone || '').trim(),
    });
  }
  return out;
}

export default function BulkComposer({ t, state, initialRecipients = [], onQueued, onToast }) {
  const accounts = state.accounts || [];
  const signatures = state.signatures || [];
  const defaultAccount = accounts.find((a) => a.authType === 'resend') || accounts[0];
  const [accountId, setAccountId] = useState(defaultAccount?.id || '');
  const [recipients, setRecipients] = useState(() => dedupeRecipients(initialRecipients));
  const [manualText, setManualText] = useState('');
  const [loadProjectId, setLoadProjectId] = useState('all');
  const [subject, setSubject] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [delaySeconds, setDelaySeconds] = useState(defaultAccount?.authType === 'resend' ? 2 : 5);
  const [includeUnsubscribe, setIncludeUnsubscribe] = useState(true);
  const [showPreview, setShowPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const editorRef = useRef(null);
  const htmlRef = useRef('');
  const textRef = useRef('');

  const account = accounts.find((a) => a.id === accountId);
  const isResend = account?.authType === 'resend';

  const onReady = (editor) => {
    editorRef.current = editor;
    const sig = signatures.find((s) => s.id === account?.signatureNew);
    if (sig) setSignature(editor, sig.html);
    htmlRef.current = editor.getHTML();
    textRef.current = editor.getText({ blockSeparator: '\n' });
  };

  const changeAccount = (nextId) => {
    setAccountId(nextId);
    const nextAcc = accounts.find((a) => a.id === nextId);
    setDelaySeconds(nextAcc?.authType === 'resend' ? 2 : 5);
    const sig = signatures.find((s) => s.id === nextAcc?.signatureNew);
    setSignature(editorRef.current, sig?.html || '');
  };

  const addManual = () => {
    const raw = manualText.trim();
    if (!raw) return;
    const parsed = parseAddresses(raw.replace(/\r?\n/g, ','));
    if (!parsed.length) {
      onToast(t('bulkNoValidEmails'), 'error');
      return;
    }
    setRecipients((cur) => dedupeRecipients([...cur, ...parsed.map((a) => ({ email: a.address, name: a.name || '' }))]));
    setManualText('');
  };

  const loadFromContacts = async () => {
    try {
      const res = await api.listContacts({ projectId: loadProjectId });
      const saved = res?.saved || [];
      if (!saved.length) {
        onToast(t('noContacts'), 'error');
        return;
      }
      setRecipients((cur) => dedupeRecipients([...cur, ...saved]));
      onToast(t('bulkLoadedContacts', { n: saved.length }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const loadFromFile = async () => {
    try {
      const list = await api.parseContactsFile();
      if (!list) return;
      if (!list.length) {
        onToast(t('bulkNoValidEmails'), 'error');
        return;
      }
      setRecipients((cur) => dedupeRecipients([...cur, ...list]));
      onToast(t('bulkLoadedContacts', { n: list.length }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const insertVar = (token) => {
    const editor = editorRef.current;
    if (editor) editor.chain().focus().insertContent(token).run();
  };

  const addFiles = async () => {
    try {
      const files = await api.pickFiles();
      if (files?.length) setAttachments((cur) => [...cur, ...files]);
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const totalDurationSec = recipients.length > 1 ? (recipients.length - 1) * delaySeconds : 0;
  const durationLabel = useMemo(() => {
    if (totalDurationSec < 60) return t('seconds', { n: Math.max(delaySeconds, totalDurationSec) });
    const mins = Math.ceil(totalDurationSec / 60);
    return t('bulkMinutes', { n: mins });
  }, [totalDurationSec, delaySeconds, t]);

  const canSubmit = Boolean(accountId && recipients.length > 0 && subject.trim());

  const submit = async () => {
    setSending(true);
    try {
      const res = await api.sendBulk({
        accountId,
        recipients,
        subject,
        html: htmlRef.current,
        body: textRef.current,
        attachments,
        delaySeconds,
        includeUnsubscribe,
      });
      setConfirming(false);
      onToast(t('bulkQueuedSuccess', { n: res.queued }));
      onQueued?.(res.state);
    } catch (error) {
      onToast(errorText(error), 'error');
      setConfirming(false);
    } finally {
      setSending(false);
    }
  };

  const sampleRecipient = recipients[0] || { name: 'Sara Ahmed', company: 'Emargy', email: 'sara@example.com' };

  return (
    <div className="page bulk-page">
      <header className="page-head">
        <h1>{t('bulkTitle')}</h1>
        <p>{t('bulkHint')}</p>
      </header>

      <div className="bulk-grid">
        {/* Card 1: Sender & Recipients */}
        <section className="settings-card bulk-card">
          <h3>{t('bulkSenderRecipients')}</h3>
          <label className="field">
            <span>{t('from')}</span>
            <select value={accountId} onChange={(e) => changeAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName ? `${a.displayName} — ${a.email}` : a.email}{a.authType === 'resend' ? ' (Resend API)' : ''}
                </option>
              ))}
            </select>
          </label>

          <div className={classNames('bulk-provider-note', isResend ? 'ok' : 'warn')}>
            {isResend ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{isResend ? t('bulkResendGood') : t('bulkSmtpWarning')}</span>
          </div>

          <div className="bulk-sources">
            <div className="bulk-source-row">
              <select value={loadProjectId} onChange={(e) => setLoadProjectId(e.target.value)} aria-label={t('project')}>
                <option value="all">{t('ruleAllProjects')}</option>
                {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button type="button" className="button ghost small" onClick={loadFromContacts}><Users size={14} />{t('bulkLoadContacts')}</button>
              <button type="button" className="button ghost small" onClick={loadFromFile}><FileSpreadsheet size={14} />{t('bulkImportCsv')}</button>
            </div>

            <div className="bulk-manual-row">
              <textarea
                rows={2}
                dir="ltr"
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={t('bulkManualHint')}
              />
              <button type="button" className="button ghost small" disabled={!manualText.trim()} onClick={addManual}><Plus size={14} />{t('add')}</button>
            </div>
          </div>

          <div className="bulk-recipients-head">
            <strong>{t('bulkRecipientsCount', { n: recipients.length })}</strong>
            {!!recipients.length && (
              <button type="button" className="link-button danger-text" onClick={() => setRecipients([])}>{t('clearAll')}</button>
            )}
          </div>
          {recipients.length ? (
            <div className="bulk-chips">
              {recipients.slice(0, 120).map((r) => (
                <span key={r.email} className="bulk-chip">
                  <span dir="auto">{r.name ? `${r.name} <${r.email}>` : r.email}</span>
                  <button type="button" onClick={() => setRecipients((cur) => cur.filter((x) => x.email !== r.email))} aria-label={t('remove')}><X size={12} /></button>
                </span>
              ))}
              {recipients.length > 120 && <span className="muted">+{recipients.length - 120} …</span>}
            </div>
          ) : (
            <p className="muted empty-note">{t('bulkRecipientsEmpty')}</p>
          )}
        </section>

        {/* Card 2: Personalized Message */}
        <section className="settings-card bulk-card">
          <div className="bulk-msg-head">
            <h3>{t('bulkMessageContent')}</h3>
            <button type="button" className="button ghost small" onClick={() => setShowPreview(!showPreview)}>
              <Eye size={14} />{t('preview')}
            </button>
          </div>

          <label className="field">
            <span>{t('subject')}</span>
            <input dir="auto" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t('bulkSubjectHint')} />
          </label>

          <div className="bulk-vars">
            <span className="muted">{t('bulkPersonalize')}:</span>
            {MERGE_VARS.map(([token, labelKey]) => (
              <button key={token} type="button" className="bulk-var-pill" onClick={() => insertVar(token)} title={token}>
                <span>{t(labelKey)}</span>
                <code dir="ltr">{token}</code>
              </button>
            ))}
          </div>

          <RichEditor
            t={t}
            content="<p></p>"
            onChange={(html, editor) => { htmlRef.current = html; textRef.current = editor.getText({ blockSeparator: '\n' }); }}
            onReady={onReady}
            placeholder={t('writeMessage')}
            onError={(m) => onToast(m, 'error')}
            className="sig-rich-editor bulk-editor"
          />

          {showPreview && (
            <div className="bulk-preview">
              <small className="muted">{t('bulkPreviewFor', { who: sampleRecipient.name ? `${sampleRecipient.name} (${sampleRecipient.email})` : sampleRecipient.email })}</small>
              <strong dir="auto">{renderPreview(subject || t('noSubject'), sampleRecipient)}</strong>
              <p dir="auto">{renderPreview(textRef.current || '', sampleRecipient).slice(0, 400)}</p>
            </div>
          )}

          <div className="bulk-attach-bar">
            <button type="button" className="button ghost small" onClick={addFiles}><Paperclip size={14} />{t('attach')}</button>
            {attachments.map((file, idx) => (
              <span key={`${file.filename}-${idx}`} className="file-pill">
                <Paperclip size={13} /><span dir="auto">{file.filename}</span><small>{formatSize(file.size)}</small>
                <button type="button" onClick={() => setAttachments((cur) => cur.filter((_, i) => i !== idx))} aria-label={t('remove')}><X size={12} /></button>
              </span>
            ))}
          </div>
        </section>

        {/* Card 3: Safe Pacing & Send */}
        <section className="settings-card bulk-card bulk-footer-card">
          <div className="bulk-pacing-row">
            <label className="field">
              <span>{t('bulkDelayLabel')}</span>
              <select value={delaySeconds} onChange={(e) => setDelaySeconds(Number(e.target.value))}>
                {DELAYS.map((s) => <option key={s} value={s}>{t('bulkEverySeconds', { n: s })}</option>)}
              </select>
            </label>
            <label className="check bulk-unsub-check">
              <input type="checkbox" checked={includeUnsubscribe} onChange={(e) => setIncludeUnsubscribe(e.target.checked)} />
              <span>{t('bulkIncludeUnsubscribe')}</span>
            </label>
          </div>

          <div className="bulk-submit-bar">
            <span className="muted">
              {recipients.length > 0 ? t('bulkEstimate', { n: recipients.length, duration: durationLabel }) : t('bulkRecipientsEmpty')}
            </span>
            <button type="button" className="button primary" disabled={!canSubmit || sending} onClick={() => setConfirming(true)}>
              {sending ? <LoaderCircle className="spin" size={16} /> : <Send size={16} />}
              {t('bulkQueueButton', { n: recipients.length })}
            </button>
          </div>
        </section>
      </div>

      {confirming && (
        <Modal title={t('bulkConfirmTitle')} onClose={() => setConfirming(false)} width="520px">
          <div className="modal-body confirm-send">
            <ShieldCheck size={26} className="confirm-icon" />
            <p className="section-hint">{t('bulkConfirmBody', { n: recipients.length, delay: delaySeconds, duration: durationLabel })}</p>
            <dl>
              <dt>{t('from')}</dt><dd dir="ltr">{account?.email}</dd>
              <dt>{t('subject')}</dt><dd dir="auto">{subject}</dd>
              <dt>{t('bulkRecipientsLabel')}</dt><dd>{recipients.length}</dd>
            </dl>
            <div className="modal-actions">
              <button type="button" className="button ghost" onClick={() => setConfirming(false)}>{t('cancel')}</button>
              <button type="button" className="button primary" autoFocus disabled={sending} onClick={submit}>
                {sending ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}
                {t('bulkStartQueue')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
