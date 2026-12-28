import { useEffect, useState } from 'react';
import {
  AlarmClock, AlertTriangle, BellRing, BookmarkPlus, CalendarClock, Check, Clock, Download, FileText, Mail, MailOpen, Paperclip, Pencil, Plus, RotateCcw, Search, Send, ShieldCheck, Trash2, Upload, Users, X,
} from 'lucide-react';
import WhenPicker from './WhenPicker';
import { classNames, displayName, formatFullDate, formatListDate, formatWhen } from '../lib/format';

const api = window.emargy;

export function DraftsPage({ t, language, state, setState, onOpenDraft }) {
  const accounts = Object.fromEntries(state.accounts.map((a) => [a.id, a]));
  return (
    <div className="page">
      <header className="page-head"><h1>{t('drafts')}</h1><p>{t('draftsHint')}</p></header>
      <div className="page-list">
        {state.drafts.map((draft) => (
          <div key={draft.id} className="page-row">
            <button className="page-row-main" onClick={() => onOpenDraft(draft.id)}>
              <FileText size={17} className="muted-icon" />
              <span className="page-row-text">
                <strong dir="auto">{draft.subject || t('noSubject')}</strong>
                <small dir="auto">{draft.to ? `${t('toLabel')} ${displayName(draft.to)}` : t('noRecipients')} · {accounts[draft.accountId]?.email}</small>
              </span>
              {draft.attachmentCount > 0 && <Paperclip size={14} className="muted-icon" />}
              <time>{formatListDate(draft.updatedAt, language)}</time>
            </button>
            <button className="icon-button quiet" onClick={async () => setState(await api.deleteDraft(draft.id))} title={t('delete')} aria-label={t('delete')}><Trash2 size={15} /></button>
          </div>
        ))}
        {!state.drafts.length && <div className="page-empty"><FileText size={30} strokeWidth={1.4} /><h3>{t('noDrafts')}</h3></div>}
      </div>
    </div>
  );
}

export function OutboxPage({ t, language, state, setState, onToast, onEdit }) {
  const accounts = Object.fromEntries(state.accounts.map((a) => [a.id, a]));
  const label = { queued: t('statusQueued'), sending: t('statusSending'), sent: t('statusSent'), failed: t('statusFailed') };
  const isScheduled = (item) => item.status === 'queued' && item.attempts === 0 && item.nextAttemptAt > Date.now() + 60_000;
  const act = (fn) => fn().then(setState).catch((e) => onToast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error'));
  return (
    <div className="page">
      <header className="page-head"><h1>{t('outbox')}</h1><p>{t('outboxHint')}</p></header>
      <div className="page-list">
        {state.outbox.map((item) => (
          <div key={item.id} className={classNames('page-row', `out-${item.status}`)}>
            <div className="page-row-main static">
              {item.status === 'sent' ? <Check size={17} className="ok-icon" /> : item.status === 'failed' ? <AlertTriangle size={17} className="warn-icon" /> : isScheduled(item) ? <CalendarClock size={17} className="scheduled-tag" /> : <Clock size={17} className="muted-icon" />}
              <span className="page-row-text">
                <strong dir="auto">{item.subject || t('noSubject')}</strong>
                <small dir="auto">
                  {isScheduled(item) ? <span className="scheduled-tag">{t('scheduledFor', { when: formatWhen(item.nextAttemptAt, language) })}</span> : label[item.status]} · {t('toLabel')} {displayName(item.to)} · {accounts[item.accountId]?.email}
                  {item.status === 'queued' && item.attempts > 0 && ` · ${t('nextAttempt')} ${formatListDate(item.nextAttemptAt, language)}`}
                </small>
                {item.lastError && item.status !== 'sent' && <small className="error-text">{item.lastError}</small>}
              </span>
              <time>{formatListDate(item.sentAt || item.createdAt, language)}</time>
            </div>
            {item.status === 'failed' && <button className="button ghost small" onClick={() => act(() => api.retryOutbox(item.id))}><RotateCcw size={14} />{t('retry')}</button>}
            {isScheduled(item) && <button className="button ghost small" onClick={() => act(() => api.sendNow(item.id))}><Send size={14} />{t('sendNow')}</button>}
            {isScheduled(item) && onEdit && <button className="button ghost small" onClick={() => onEdit(item.id)}><Pencil size={14} />{t('edit')}</button>}
            {item.status !== 'sending' && <button className="icon-button quiet" onClick={() => act(() => api.removeOutbox(item.id))} title={t('remove')} aria-label={t('remove')}><X size={15} /></button>}
          </div>
        ))}
        {!state.outbox.length && <div className="page-empty"><Clock size={30} strokeWidth={1.4} /><h3>{t('outboxEmpty')}</h3></div>}
      </div>
    </div>
  );
}

const ACTION_KEYS = {
  'message.approved_by_user': 'act_send_requested', 'message.sent': 'act_sent', 'message.send_failed': 'act_send_failed',
  'message.send_retry_scheduled': 'act_retry', 'message.send_undone': 'act_undone', 'message.deleted': 'act_deleted', 'message.archived': 'act_archived',
  'account.created': 'act_account_added', 'account.deleted': 'act_account_deleted', 'account.updated': 'act_account_updated',
  'project.created': 'act_project_added', 'project.deleted': 'act_project_deleted', 'images.sender_trusted': 'act_images_trusted',
  'attachment.saved': 'act_attachment_saved', 'message.saved': 'act_message_saved', 'storage.migrated_from_prototype': 'act_migrated', 'outbox.removed': 'act_outbox_removed',
};

export function ActivityPage({ t, language, state }) {
  const [entries, setEntries] = useState([]);
  useEffect(() => { api.listAudit().then(setEntries).catch(() => {}); }, [state]);
  const describe = (entry) => {
    const d = entry.details || {};
    return [d.subject, d.to, d.email, d.name, d.sender, d.filename, d.count && t('countItems', { n: d.count }), d.error].filter(Boolean).join(' — ');
  };
  return (
    <div className="page">
      <header className="page-head"><h1>{t('activity')}</h1><p>{t('activityHint')}</p></header>
      <div className="page-list">
        {entries.map((entry) => (
          <div key={entry.id} className="page-row">
            <div className="page-row-main static">
              <ShieldCheck size={16} className="muted-icon" />
              <span className="page-row-text"><strong>{t(ACTION_KEYS[entry.action], null, entry.action)}</strong><small dir="auto">{describe(entry)}</small></span>
              <time title={formatFullDate(entry.at, language)}>{formatListDate(entry.at, language)}</time>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Follow-ups waiting for a reply, and conversations snoozed out of the inbox. */
export function RemindersPage({ t, language, state, setState, onToast, onOpen }) {
  const [postponing, setPostponing] = useState(null);
  const accounts = Object.fromEntries(state.accounts.map((a) => [a.id, a]));
  const act = (fn) => fn().then(setState).catch((e) => onToast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error'));
  const reminders = state.reminders || [];
  const due = reminders.filter((r) => r.kind === 'followup' && r.status === 'due');
  const waiting = reminders.filter((r) => r.kind === 'followup' && r.status === 'waiting');
  const snoozed = reminders.filter((r) => r.kind === 'snooze');
  const row = (r, { icon: Icon, line, actions }) => (
    <div key={r.id} className={classNames('page-row', r.status === 'due' && 'due')}>
      {(() => {
        const inner = (
          <>
            <Icon size={17} className={r.status === 'due' ? 'warn-icon' : 'muted-icon'} />
            <span className="page-row-text">
              <strong dir="auto">{r.subject || t('noSubject')}</strong>
              <small dir="auto">{line} · {accounts[r.accountId]?.email}</small>
            </span>
          </>
        );
        return r.openId
          ? <button className="page-row-main" onClick={() => onOpen(r.openId)}>{inner}</button>
          : <div className="page-row-main static">{inner}</div>;
      })()}
      <span className="reminder-actions">{actions}</span>
    </div>
  );
  const later = (r) => <button className="button ghost small" onClick={() => setPostponing(r)}><AlarmClock size={14} />{t('later')}</button>;
  const done = (r, label = t('done')) => <button className="button ghost small" onClick={() => act(() => api.dismissReminder(r.id))}><Check size={14} />{label}</button>;
  return (
    <div className="page">
      <header className="page-head"><h1>{t('reminders')}</h1><p>{t('remindersHint')}</p></header>
      <div className="page-list">
        {!!due.length && (
          <section className="reminder-section">
            <h2>{t('noReplyYet')}</h2>
            {due.map((r) => row(r, {
              icon: BellRing,
              line: t('noReplySince', { who: displayName(r.to), when: formatListDate(r.sentAt, language) }),
              actions: <>{r.openId && <button className="button primary small" onClick={() => onOpen(r.openId)}><MailOpen size={14} />{t('open')}</button>}{later(r)}{done(r)}</>,
            }))}
          </section>
        )}
        {!!waiting.length && (
          <section className="reminder-section">
            <h2>{t('waitingForReply')}</h2>
            {waiting.map((r) => row(r, {
              icon: Clock,
              line: t('remindOn', { who: displayName(r.to), when: formatWhen(r.dueAt, language) }),
              actions: done(r, t('cancel')),
            }))}
          </section>
        )}
        {!!snoozed.length && (
          <section className="reminder-section">
            <h2>{t('snoozedHeading')}</h2>
            {snoozed.map((r) => row(r, {
              icon: AlarmClock,
              line: t('backOn', { who: displayName(r.from || ''), when: formatWhen(r.dueAt, language) }),
              actions: <>{later(r)}{done(r, t('unsnooze'))}</>,
            }))}
          </section>
        )}
        {!reminders.length && <div className="page-empty"><BellRing size={30} strokeWidth={1.4} /><h3>{t('noReminders')}</h3><p>{t('noRemindersHint')}</p></div>}
      </div>
      {postponing && (
        <WhenPicker
          t={t}
          language={language}
          title={postponing.kind === 'snooze' ? t('snoozeTitle') : t('remindAgain')}
          confirmLabel={t('save')}
          onPick={(until) => { const r = postponing; setPostponing(null); act(() => api.postponeReminder({ id: r.id, until })); }}
          onClose={() => setPostponing(null)}
        />
      )}
    </div>
  );
}

export function ContactsPage({ t, state, onComposeTo, onBulkCompose, onToast }) {
  const [projectId, setProjectId] = useState('all');
  const [query, setQuery] = useState('');
  const [data, setData] = useState({ saved: [], discovered: [] });
  const [editing, setEditing] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const projectsById = Object.fromEntries(state.projects.map((p) => [p.id, p]));
  const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  const load = () => {
    api.listContacts({ projectId, query }).then(setData).catch(() => {});
  };
  useEffect(() => { load(); }, [projectId, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSelect = (id) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const doImport = async () => {
    try {
      const res = await api.importContacts({ projectId });
      if (!res) return;
      load();
      onToast(t('contactsImported', { imported: res.imported, skipped: res.skipped }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const doExport = async (format) => {
    try {
      const res = await api.exportContacts({ projectId, format });
      if (!res) return;
      onToast(t('contactsExported', { n: res.count }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const launchBulk = () => {
    const picked = selected.size
      ? data.saved.filter((c) => selected.has(c.id))
      : data.saved;
    onBulkCompose?.(picked);
  };

  const save = async (event) => {
    event.preventDefault();
    try {
      await api.saveContact(editing);
      setEditing(null);
      load();
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const quickSave = async (contact) => {
    try {
      await api.saveContact({
        projectId: contact.projectId || (projectId === 'all' ? 'all' : projectId),
        name: contact.name || '',
        email: contact.email,
      });
      load();
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const remove = async (id) => {
    try {
      await api.deleteContact(id);
      load();
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const emptyForm = () => ({
    projectId: projectId === 'all' ? (state.projects[0]?.id || 'all') : projectId,
    name: '',
    email: '',
    company: '',
    phone: '',
    notes: '',
  });

  return (
    <div className="page contacts-page">
      <header className="page-head">
        <h1>{t('contacts')}</h1>
        <p>{t('contactsHint')}</p>
      </header>
      <div className="contacts-toolbar">
        <div className="contacts-filter-pills">
          <button className={classNames('filter-pill', projectId === 'all' && 'on')} onClick={() => setProjectId('all')}>{t('ruleAllProjects')}</button>
          {state.projects.map((p) => (
            <button key={p.id} className={classNames('filter-pill', projectId === p.id && 'on')} style={{ '--project': p.color }} onClick={() => setProjectId(p.id)}>
              <span className="picker-dot" />{p.name}
            </button>
          ))}
        </div>
        <div className="contacts-controls">
          <div className="contacts-search">
            <Search size={15} />
            <input dir="auto" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('searchContacts')} />
          </div>
          <button type="button" className="button ghost" onClick={doImport}><Upload size={15} />{t('importContacts')}</button>
          <button type="button" className="button ghost" disabled={!data.saved.length} onClick={() => doExport('csv')}><Download size={15} />CSV</button>
          <button type="button" className="button ghost" disabled={!data.saved.length} onClick={() => doExport('vcard')}><Download size={15} />vCard</button>
          {onBulkCompose && (
            <button type="button" className="button ghost" onClick={launchBulk}>
              <Send size={14} />{selected.size ? t('bulkSendSelected', { n: selected.size }) : t('bulkTitle')}
            </button>
          )}
          <button type="button" className="button primary" onClick={() => setEditing(emptyForm())}><Plus size={15} />{t('newContact')}</button>
        </div>
      </div>

      {editing && (
        <form className="signature-editor contact-form" onSubmit={save}>
          <div className="card-grid">
            <label className="field"><span>{t('contactName')}</span><input autoFocus dir="auto" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label className="field"><span>{t('email')}</span><input type="email" dir="ltr" required value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} /></label>
            <label className="field">
              <span>{t('project')}</span>
              <select value={editing.projectId || 'all'} onChange={(e) => setEditing({ ...editing, projectId: e.target.value })}>
                <option value="all">{t('ruleAllProjects')}</option>
                {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="field"><span>{t('contactCompany')}</span><input dir="auto" value={editing.company || ''} onChange={(e) => setEditing({ ...editing, company: e.target.value })} /></label>
            <label className="field"><span>{t('contactPhone')}</span><input dir="ltr" value={editing.phone || ''} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} /></label>
            <label className="field"><span>{t('contactNotes')}</span><input dir="auto" value={editing.notes || ''} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} /></label>
          </div>
          <div className="setup-actions">
            <button type="button" className="button ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
            <button type="submit" className="button primary" disabled={!editing.email.trim()}><Check size={15} />{t('save')}</button>
          </div>
        </form>
      )}

      <div className="page-list">
        {!!data.saved.length && (
          <section className="reminder-section">
            <h2>{t('savedContacts')} ({data.saved.length})</h2>
            {data.saved.map((c) => {
              const proj = projectsById[c.projectId];
              return (
                <div key={c.id} className={classNames('page-row', selected.has(c.id) && 'is-selected')}>
                  <label className="contact-check">
                    <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleSelect(c.id)} aria-label={c.name || c.email} />
                  </label>
                  <div className="page-row-main static">
                    <Users size={16} className="muted-icon" />
                    <span className="page-row-text">
                      <strong dir="auto">{c.name || c.email}</strong>
                      <small dir="auto">{c.email}{c.company ? ` · ${c.company}` : ''}{c.phone ? ` · ${c.phone}` : ''}{c.notes ? ` — ${c.notes}` : ''}</small>
                    </span>
                    {proj && <span className="project-tag" style={{ '--project': proj.color }}>{proj.name}</span>}
                  </div>
                  <button className="icon-button quiet" onClick={() => onComposeTo(c)} title={t('newMessage')} aria-label={t('newMessage')}><Mail size={15} /></button>
                  <button className="icon-button quiet" onClick={() => setEditing({ ...c })} title={t('edit')} aria-label={t('edit')}><Pencil size={15} /></button>
                  <button className="icon-button quiet" onClick={() => remove(c.id)} title={t('delete')} aria-label={t('delete')}><Trash2 size={15} /></button>
                </div>
              );
            })}
          </section>
        )}

        {!!data.discovered.length && (
          <section className="reminder-section">
            <h2>{t('recentFromMail')} ({data.discovered.length})</h2>
            {data.discovered.map((c) => {
              const proj = projectsById[c.projectId];
              return (
                <div key={c.id} className="page-row">
                  <div className="page-row-main static">
                    <Mail size={15} className="muted-icon" />
                    <span className="page-row-text">
                      <strong dir="auto">{c.name || c.email}</strong>
                      <small dir="ltr">{c.email}</small>
                    </span>
                    {proj && <span className="project-tag" style={{ '--project': proj.color }}>{proj.name}</span>}
                  </div>
                  <button className="icon-button quiet" onClick={() => quickSave(c)} title={t('saveContact')} aria-label={t('saveContact')}><BookmarkPlus size={15} /></button>
                  <button className="icon-button quiet" onClick={() => onComposeTo(c)} title={t('newMessage')} aria-label={t('newMessage')}><Send size={15} /></button>
                </div>
              );
            })}
          </section>
        )}

        {!data.saved.length && !data.discovered.length && (
          <div className="page-empty"><Users size={30} strokeWidth={1.4} /><h3>{t('noContacts')}</h3><p>{t('noContactsHint')}</p></div>
        )}
      </div>
    </div>
  );
}
