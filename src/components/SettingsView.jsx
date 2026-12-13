import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, Download, HardDrive, ImagePlus, LoaderCircle, Pencil, Play, Plus, RefreshCw, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { SceneArt } from './EmptyScene';
import RichEditor from './RichEditor';
import { ColorPicker, PROJECT_COLORS } from './AccountSetup';
import AccountAvatar from './AccountAvatar';
import { classNames, formatSize, squarePicture } from '../lib/format';

const api = window.emargy;
const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const TABS = ['general', 'notifications', 'appearance', 'accounts', 'signatures', 'templates', 'rules', 'projects', 'security'];

function Toggle({ checked, onChange, label, hint }) {
  return (
    <label className="setting-toggle">
      <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Segmented({ value, options, onChange, label }) {
  return (
    <div className="setting-row">
      <strong>{label}</strong>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map(([key, text]) => <button key={key} role="radio" aria-checked={value === key} className={classNames(value === key && 'on')} onClick={() => onChange(key)}>{text}</button>)}
      </div>
    </div>
  );
}

function UpdateSetting({ t, enabled, onChange }) {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    api.updateStatus().then(setStatus).catch(() => {});
    return api.onUpdateStatus(setStatus);
  }, []);
  const label = status && {
    checking: t('updateChecking'),
    current: t('updateCurrent'),
    downloading: t('updateDownloading', { version: status.version }),
    ready: t('updateReady', { version: status.version }),
    available: t('updateAvailable', { version: status.version }),
    error: t('updateError', { error: status.error }),
  }[status.state];
  if (status?.state === 'store') {
    return (
      <div className="setting-row">
        <span><strong>{t('version', { version: status.currentVersion || '' })}</strong><small>{t('updateFromStore')}</small></span>
        <button className="button ghost" onClick={() => api.openHelp('storePage')}>{t('openInStore')}</button>
      </div>
    );
  }
  return (
    <>
      <Toggle label={t('autoUpdate')} hint={t('autoUpdateHint')} checked={enabled} onChange={onChange} />
      <div className="setting-row">
        <span><strong>{t('version', { version: status?.currentVersion || '' })}</strong>{label && <small>{label}</small>}</span>
        {status?.state === 'ready'
          ? <button className="button primary" onClick={() => api.installUpdate()}>{t('updateRestart')}</button>
          : <button className="button ghost" disabled={status?.state === 'checking' || status?.state === 'downloading'} onClick={() => api.checkForUpdate().then(setStatus)}>{t('updateCheckNow')}</button>}
      </div>
    </>
  );
}

function AiSetting({ t, value, onChange, onToast }) {
  const [tools, setTools] = useState([]);
  const [cfg, setCfg] = useState(null);
  const [geminiKey, setGeminiKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [saving, setSaving] = useState(false);

  const reload = () => {
    api.aiStatus().then(setTools).catch(() => setTools([]));
    api.aiConfig?.().then(setCfg).catch(() => {});
  };
  useEffect(() => { reload(); }, []);

  const installed = tools.filter((tool) => tool.available);
  const saveCfg = async (extra = {}) => {
    if (!cfg) return;
    setSaving(true);
    try {
      const payload = {
        ollamaUrl: cfg.ollamaUrl,
        ollamaModel: cfg.ollamaModel,
        geminiModel: cfg.geminiModel,
        openaiModel: cfg.openaiModel,
        ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
        ...(openaiKey.trim() ? { openaiApiKey: openaiKey.trim() } : {}),
        ...extra,
      };
      const updated = await api.saveAiConfig(payload);
      setCfg(updated);
      setGeminiKey('');
      setOpenaiKey('');
      api.aiStatus().then(setTools).catch(() => {});
      onToast?.(t('saved'));
    } catch (error) {
      onToast?.(errorText(error), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="setting-block ai-setting-block">
      <div className="setting-row">
        <span>
          <strong>{t('aiAssistant')}</strong>
          <small>{t('aiSettingHint')}</small>
          <small>{installed.length ? t('aiInstalled', { names: installed.map((tool) => tool.label).join('، ') }) : t('aiNoneInstalled')}</small>
        </span>
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={t('aiAssistant')}>
          <option value="auto">{t('aiAuto')}</option>
          {tools.map((tool) => (
            <option key={tool.id} value={tool.id} disabled={!tool.available && ['claude', 'codex'].includes(tool.id)}>
              {tool.available ? tool.label : `${tool.label} — ${t('aiNotConfigured')}`}
            </option>
          ))}
          <option value="off">{t('off')}</option>
        </select>
      </div>
      {cfg && ['ollama', 'gemini', 'openai'].includes(value) && (
        <div className="ai-provider-config">
          {value === 'ollama' && (
            <div className="card-grid">
              <label className="field"><span>{t('aiOllamaUrl')}</span><input dir="ltr" value={cfg.ollamaUrl} onChange={(e) => setCfg({ ...cfg, ollamaUrl: e.target.value })} placeholder="http://127.0.0.1:11434" /></label>
              <label className="field"><span>{t('aiModel')}</span><input dir="ltr" value={cfg.ollamaModel} onChange={(e) => setCfg({ ...cfg, ollamaModel: e.target.value })} placeholder="llama3.2 / qwen2.5" /></label>
            </div>
          )}
          {value === 'gemini' && (
            <div className="card-grid">
              <label className="field">
                <span>{t('aiApiKey')} {cfg.hasGeminiKey && <small className="muted">({t('saved')})</small>}</span>
                <input type="password" dir="ltr" autoComplete="new-password" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} placeholder={cfg.hasGeminiKey ? '••••••••' : 'AIza…'} />
              </label>
              <label className="field"><span>{t('aiModel')}</span><input dir="ltr" value={cfg.geminiModel} onChange={(e) => setCfg({ ...cfg, geminiModel: e.target.value })} placeholder="gemini-2.5-flash" /></label>
            </div>
          )}
          {value === 'openai' && (
            <div className="card-grid">
              <label className="field">
                <span>{t('aiApiKey')} {cfg.hasOpenaiKey && <small className="muted">({t('saved')})</small>}</span>
                <input type="password" dir="ltr" autoComplete="new-password" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} placeholder={cfg.hasOpenaiKey ? '••••••••' : 'sk-…'} />
              </label>
              <label className="field"><span>{t('aiModel')}</span><input dir="ltr" value={cfg.openaiModel} onChange={(e) => setCfg({ ...cfg, openaiModel: e.target.value })} placeholder="gpt-4o-mini" /></label>
            </div>
          )}
          <div className="security-actions">
            <button type="button" className="button primary small" disabled={saving} onClick={() => saveCfg()}><Check size={14} />{t('save')}</button>
            {value === 'gemini' && cfg.hasGeminiKey && <button type="button" className="button ghost small danger-text" disabled={saving} onClick={() => saveCfg({ geminiApiKey: null })}>{t('remove')}</button>}
            {value === 'openai' && cfg.hasOpenaiKey && <button type="button" className="button ghost small danger-text" disabled={saving} onClick={() => saveCfg({ openaiApiKey: null })}>{t('remove')}</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function Notifications({ t, state, setState }) {
  const s = state.settings;
  const update = async (changes) => setState(await api.updateSettings(changes));
  const quiet = s.quietHours || { enabled: false, from: '22:00', to: '07:00' };
  const muted = new Set(s.mutedProjects || []);
  const toggleProject = (id) => {
    const next = new Set(muted);
    if (next.has(id)) next.delete(id); else next.add(id);
    update({ mutedProjects: [...next] });
  };
  return (
    <div className="settings-section">
      <Segmented label={t('notifyMode')} value={s.notifyMode || 'all'} options={[['all', t('notifyAll')], ['important', t('notifyImportant')], ['off', t('off')]]} onChange={(v) => update({ notifyMode: v })} />
      <p className="setting-note">{t('notifyModeHint')}</p>
      <Toggle label={t('notifyPreview')} hint={t('notifyPreviewHint')} checked={s.notifyPreview !== false} onChange={(v) => update({ notifyPreview: v })} />
      <Toggle label={t('notifySound')} checked={s.notifySound !== false} onChange={(v) => update({ notifySound: v })} />
      <Toggle label={t('taskbarBadge')} hint={t('taskbarBadgeHint')} checked={s.taskbarBadge !== false} onChange={(v) => update({ taskbarBadge: v })} />
      {s.inboxTabs !== false && <Toggle label={t('notifyPrimaryOnly')} hint={t('notifyPrimaryOnlyHint')} checked={Boolean(s.notifyPrimaryOnly)} onChange={(v) => update({ notifyPrimaryOnly: v })} />}
      <div className="setting-row quiet-hours">
        <span><strong>{t('quietHours')}</strong><small>{t('quietHoursHint')}</small></span>
        <span className="quiet-controls">
          <input type="checkbox" role="switch" aria-label={t('quietHours')} checked={quiet.enabled} onChange={(e) => update({ quietHours: { ...quiet, enabled: e.target.checked } })} />
          <label>{t('from')} <input type="time" value={quiet.from} disabled={!quiet.enabled} onChange={(e) => e.target.value && update({ quietHours: { ...quiet, from: e.target.value } })} /></label>
          <label>{t('until')} <input type="time" value={quiet.to} disabled={!quiet.enabled} onChange={(e) => e.target.value && update({ quietHours: { ...quiet, to: e.target.value } })} /></label>
        </span>
      </div>
      <Toggle label={t('aiAlerts')} hint={t('aiAlertsHint')} checked={Boolean(s.aiAlerts)} onChange={(v) => update({ aiAlerts: v })} />
      <div className="setting-block">
        <strong>{t('notifyProjects')}</strong>
        <small>{t('notifyProjectsHint')}</small>
        <div className="project-switches">
          {state.projects.map((project) => (
            <label key={project.id} className="project-switch" style={{ '--project': project.color }}>
              <input type="checkbox" checked={!muted.has(project.id)} onChange={() => toggleProject(project.id)} />
              <span className="project-tag">{project.name}</span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

function Appearance({ t, state, setState, onToast, onSceneChanged }) {
  const s = state.settings;
  const update = async (changes) => setState(await api.updateSettings(changes));
  const [image, setImage] = useState(null);
  useEffect(() => { api.sceneImage().then(setImage).catch(() => {}); }, []);
  const pick = async () => {
    try {
      const dataUrl = await api.pickImage();
      if (!dataUrl) return;
      setState(await api.setSceneImage(dataUrl));
      setImage(dataUrl);
      onSceneChanged?.();
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const remove = async () => {
    setState(await api.setSceneImage(null));
    setImage(null);
    onSceneChanged?.();
  };
  const choices = [['trays', t('sceneTrays')], ['dawn', t('sceneDawn')], ['night', t('sceneNight')], ['plain', t('scenePlain')]];
  return (
    <div className="settings-section">
      <Segmented label={t('theme')} value={s.theme} options={[['system', t('themeSystem')], ['light', t('themeLight')], ['dark', t('themeDark')]]} onChange={(v) => update({ theme: v })} />
      <Segmented label={t('density')} value={s.density} options={[['comfortable', t('densityComfortable')], ['compact', t('densityCompact')]]} onChange={(v) => update({ density: v })} />
      <div className="setting-block">
        <strong>{t('emptyScene')}</strong>
        <small>{t('emptySceneHint')}</small>
        <div className="scene-picker" role="radiogroup" aria-label={t('emptyScene')}>
          {choices.map(([key, label]) => (
            <button key={key} role="radio" aria-checked={s.emptyScene === key} className={classNames('scene-option', s.emptyScene === key && 'on')} onClick={() => update({ emptyScene: key })}>
              <span className="scene-thumb">{key === 'plain' ? <span className="scene-plain-thumb" /> : <SceneArt kind={key} />}</span>
              <span>{label}</span>
            </button>
          ))}
          <button role="radio" aria-checked={s.emptyScene === 'custom'} className={classNames('scene-option', s.emptyScene === 'custom' && 'on')} onClick={() => (image ? update({ emptyScene: 'custom' }) : pick())}>
            <span className="scene-thumb">{image ? <SceneArt kind="custom" image={image} /> : <span className="scene-add"><ImagePlus size={20} /></span>}</span>
            <span>{t('sceneCustom')}</span>
          </button>
        </div>
        <div className="scene-actions">
          <button className="button ghost small" onClick={pick}><ImagePlus size={14} />{image ? t('sceneReplace') : t('sceneChoose')}</button>
          {image && <button className="button ghost small danger-text" onClick={remove}><Trash2 size={14} />{t('sceneRemove')}</button>}
        </div>
      </div>
    </div>
  );
}

function StorageSetting({ t, days, onDays, onToast }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.storage().then(setInfo).catch(() => {}); }, [days]);
  const free = async () => {
    setBusy(true);
    try {
      const result = await api.freeSpace();
      setInfo(result.storage);
      onToast(t('storageFreed', { size: formatSize(result.saved) }));
    } catch (error) {
      onToast(errorText(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="setting-row">
        <span><strong>{t('keepBodies')}</strong><small>{t('keepBodiesHint')}</small></span>
        <select value={days} onChange={(e) => onDays(Number(e.target.value))}>
          {[30, 90, 365, 0].map((n) => <option key={n} value={n}>{n ? t('keepDays', { n }) : t('keepForever')}</option>)}
        </select>
      </div>
      <div className="setting-row">
        <span>
          <strong>{t('storageUsed', { size: info ? formatSize(info.fileBytes) : '…' })}</strong>
          <small>{info ? t('storageDetail', { bodies: formatSize(info.bodyBytes), messages: info.messages.toLocaleString() }) : ''}</small>
        </span>
        <button className="button ghost" onClick={free} disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <HardDrive size={15} />}{t('freeSpace')}</button>
      </div>
    </>
  );
}

function General({ t, state, setState, language, onToast }) {
  const s = state.settings;
  const update = async (changes) => setState(await api.updateSettings(changes));
  const [info, setInfo] = useState(null);
  useEffect(() => { api.appInfo().then(setInfo).catch(() => {}); }, []);
  return (
    <div className="settings-section">
      <Segmented label={t('language')} value={language} options={[['ar', 'العربية'], ['en', 'English']]} onChange={async (v) => setState(await api.setLanguage(v))} />
      <div className="setting-row">
        <span><strong>{t('undoSend')}</strong><small>{t('undoSendHint')}</small></span>
        <select value={s.undoSeconds} onChange={(e) => update({ undoSeconds: Number(e.target.value) })}>
          {[0, 5, 10, 20, 30].map((n) => <option key={n} value={n}>{n ? t('seconds', { n }) : t('off')}</option>)}
        </select>
      </div>
      <Toggle label={t('confirmBeforeSend')} hint={t('confirmBeforeSendHint')} checked={s.confirmBeforeSend} onChange={(v) => update({ confirmBeforeSend: v })} />
      <Toggle label={t('spellCheck')} hint={t('spellCheckHint')} checked={s.spellCheck !== false} onChange={(v) => update({ spellCheck: v })} />
      <Toggle label={t('markReadOnOpen')} checked={s.markReadOnOpen} onChange={(v) => update({ markReadOnOpen: v })} />
      <Toggle label={t('inboxTabs')} hint={t('inboxTabsHint')} checked={s.inboxTabs !== false} onChange={(v) => update({ inboxTabs: v })} />
      <Toggle label={t('closeToTray')} hint={t('closeToTrayHint')} checked={s.closeToTray !== false} onChange={(v) => update({ closeToTray: v })} />
      {info && !info.store && !info.portable && <Toggle label={t('startAtLogin')} hint={t('startAtLoginHint')} checked={Boolean(s.startAtLogin)} onChange={(v) => update({ startAtLogin: v })} />}
      <AiSetting t={t} value={s.aiProvider || 'auto'} onChange={(v) => update({ aiProvider: v })} onToast={onToast} />
      <UpdateSetting t={t} enabled={s.autoUpdate !== false} onChange={(v) => update({ autoUpdate: v })} />
      <StorageSetting t={t} days={s.bodyCacheDays ?? 90} onDays={(v) => update({ bodyCacheDays: v })} onToast={onToast} />
    </div>
  );
}

function AccountCard({ t, account, state, setState, onToast, defaultOpen, onMove, first, last }) {
  const [open, setOpen] = useState(defaultOpen);
  const [form, setForm] = useState({ displayName: account.displayName || '', projectId: account.projectId, signatureNew: account.signatureNew || '', signatureReply: account.signatureReply || '', password: '', allAddresses: Boolean(account.allAddresses) });
  const resend = account.authType === 'resend';
  const [busy, setBusy] = useState(false);
  const status = account.sync?.status || 'idle';
  const project = state.projects.find((p) => p.id === account.projectId);
  const save = async () => {
    setBusy(true);
    try {
      const { allAddresses, ...changes } = form;
      setState(await api.updateAccount(account.id, { ...changes, password: form.password || undefined, ...(resend ? { allAddresses } : {}) }));
      setForm((f) => ({ ...f, password: '' }));
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    } finally {
      setBusy(false);
    }
  };
  const setPicture = async (picture) => {
    try {
      setState(await api.updateAccount(account.id, { picture }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const pickPicture = async () => {
    try {
      const dataUrl = await api.pickImage();
      if (dataUrl) await setPicture(await squarePicture(dataUrl));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const remove = async () => {
    if (!window.confirm(t('deleteAccountConfirm'))) return;
    setState(await api.deleteAccount(account.id));
  };
  return (
    <article className={classNames('settings-card', 'collapsible', open && 'open')}>
      <header>
        <button className="card-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="avatar-status"><AccountAvatar account={account} size={34} /><span className={classNames('status-dot', `s-${status}`)} /></span>
          <span className="card-title"><strong dir="auto">{account.displayName || account.email}</strong><small>{account.email} · {resend ? (account.resendMode === 'send' ? t('resendSendOnly') : 'Resend API') : account.imapHost}</small></span>
          {project && <span className="project-tag" style={{ '--project': project.color }}>{project.name}</span>}
          <ChevronDown size={16} className="card-chevron" />
        </button>
        <button className="icon-button quiet" disabled={first} onClick={() => onMove(-1)} title={t('moveUp')} aria-label={t('moveUp')}><ArrowUp size={15} /></button>
        <button className="icon-button quiet" disabled={last} onClick={() => onMove(1)} title={t('moveDown')} aria-label={t('moveDown')}><ArrowDown size={15} /></button>
        <button className="icon-button quiet" onClick={() => api.syncAccount(account.id).then(setState).catch((e) => onToast(errorText(e), 'error'))} title={t('syncNow')} aria-label={t('syncNow')}><RefreshCw size={15} /></button>
      </header>
      {account.sync?.error && <p className="form-error">{account.sync.error === 'MICROSOFT_SIGN_IN_AGAIN' ? t('microsoftSignInAgain') : account.sync.error}</p>}
      {open && (<>
      <div className="card-grid">
        <div className="field wide">
          <span>{t('accountPicture')}</span>
          <div className="picture-field">
            <AccountAvatar account={account} size={48} />
            <div className="picture-actions">
              <button type="button" className="button ghost small" onClick={pickPicture}><ImagePlus size={14} />{account.picture ? t('changePicture') : t('choosePicture')}</button>
              {account.picture && <button type="button" className="button ghost small danger-text" onClick={() => setPicture(null)}><Trash2 size={14} />{t('removePicture')}</button>}
            </div>
          </div>
        </div>
        <label className="field"><span>{t('yourName')}</span><input dir="auto" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></label>
        <label className="field"><span>{t('project')}</span><select value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })}>{state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="field"><span>{t('signatureNew')}</span><select value={form.signatureNew} onChange={(e) => setForm({ ...form, signatureNew: e.target.value })}><option value="">{t('noSignature')}</option>{state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label className="field"><span>{t('signatureReply')}</span><select value={form.signatureReply} onChange={(e) => setForm({ ...form, signatureReply: e.target.value })}><option value="">{t('noSignature')}</option>{state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {account.authType === 'microsoft' ? (
          <div className="field wide microsoft-renew">
            <span>{t('microsoftAccount')}</span>
            <button type="button" className="button ghost" onClick={() => api.renewMicrosoft(account.id).then(setState).then(() => onToast(t('saved'))).catch((e) => onToast(errorText(e), 'error'))}>{t('microsoftRenew')}</button>
          </div>
        ) : <label className="field wide"><span>{resend ? t('changeApiKey') : t('changePassword')}</span><input type="password" dir="ltr" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={resend ? 're_…' : t('changePasswordHint')} /></label>}
        {resend && <label className="check wide"><input type="checkbox" checked={form.allAddresses} onChange={(e) => setForm({ ...form, allAddresses: e.target.checked })} />{t('resendAllAddresses')}</label>}
      </div>
      <footer>
        <button className="button ghost danger-text" onClick={remove}><Trash2 size={15} />{t('deleteAccount')}</button>
        <button className="button primary" onClick={save} disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{t('saveChanges')}</button>
      </footer>
      </>)}
    </article>
  );
}

function Signatures({ t, state, setState, onToast }) {
  const [editing, setEditing] = useState(null);
  const [html, setHtml] = useState('');
  useEffect(() => { if (editing) setHtml(editing.html || ''); }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    try {
      setState(await api.saveSignature({ id: editing.id, name: editing.name, html }));
      onToast(t('saved'));
      setEditing(null);
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const assign = async (accountId, field, value) => {
    try {
      setState(await api.updateAccount(accountId, { [field]: value }));
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  return (
    <div className="settings-section">
      <p className="section-hint">{t('signaturesHint')}</p>
      <div className="signature-list">
        {state.signatures.map((signature) => (
          <div key={signature.id} className={classNames('signature-item', editing?.id === signature.id && 'on')}>
            <button onClick={() => setEditing({ ...signature })}><span dir="auto">{signature.name}</span></button>
            <button className="icon-button quiet" onClick={async () => setState(await api.deleteSignature(signature.id))} aria-label={t('delete')}><Trash2 size={15} /></button>
          </div>
        ))}
        <button className="button ghost" onClick={() => setEditing({ name: t('signatureDefaultName'), html: '' })}><Plus size={15} />{t('newSignature')}</button>
      </div>
      {editing && (
        <div className="signature-editor">
          <label className="field"><span>{t('signatureName')}</span><input dir="auto" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
          <RichEditor key={editing.id || 'new'} t={t} compact content={editing.html || '<p></p>'} onChange={setHtml} placeholder={t('signaturePlaceholder')} onError={(m) => onToast(m, 'error')} />
          <div className="setup-actions">
            <button className="button ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
            <button className="button primary" onClick={save}><Check size={15} />{t('saveSignature')}</button>
          </div>
        </div>
      )}
      {!!state.accounts.length && (
        <section className="settings-card security-box signature-assign">
          <h3>{t('signatureAssignTitle')}</h3>
          <p className="section-hint">{t('signatureAssignHint')}</p>
          {state.projects.map((project) => {
            const accounts = state.accounts.filter((a) => a.projectId === project.id);
            if (!accounts.length) return null;
            return (
              <div key={project.id} className="signature-assign-group" style={{ '--project': project.color }}>
                <span className="project-tag">{project.name}</span>
                {accounts.map((account) => (
                  <div key={account.id} className="signature-assign-row">
                    <span className="signature-assign-email">
                      <strong dir="auto">{account.displayName || account.email}</strong>
                      <small dir="ltr">{account.email}</small>
                    </span>
                    <label className="field">
                      <span>{t('signatureNew')}</span>
                      <select value={account.signatureNew || ''} onChange={(e) => assign(account.id, 'signatureNew', e.target.value)}>
                        <option value="">{t('noSignature')}</option>
                        {state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('signatureReply')}</span>
                      <select value={account.signatureReply || ''} onChange={(e) => assign(account.id, 'signatureReply', e.target.value)}>
                        <option value="">{t('noSignature')}</option>
                        {state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </label>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}

function Projects({ t, state, setState, onToast }) {
  const [project, setProject] = useState({ name: '', color: PROJECT_COLORS[1] });
  const [editing, setEditing] = useState(null);
  const add = async (event) => {
    event.preventDefault();
    try {
      setState(await api.createProject(project));
      setProject({ name: '', color: PROJECT_COLORS[(state.projects.length + 2) % PROJECT_COLORS.length] });
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const saveEdit = async (event) => {
    event.preventDefault();
    if (!editing || !editing.name.trim()) return;
    try {
      setState(await api.updateProject(editing.id, { name: editing.name, color: editing.color }));
      setEditing(null);
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const move = async (index, step) => {
    const ids = state.projects.map((p) => p.id);
    if (!ids[index + step]) return;
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    try {
      setState(await api.reorderProjects(ids));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  return (
    <div className="settings-section">
      <p className="section-hint">{t('projectsOrderHint')}</p>
      {state.projects.map((p, index) => {
        const count = state.accounts.filter((a) => a.projectId === p.id).length;
        const isEditing = editing?.id === p.id;
        if (isEditing) {
          return (
            <form key={p.id} className="project-line project-edit" style={{ '--project': editing.color }} onSubmit={saveEdit} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }}>
              <span className="project-swatch" />
              <div className="project-edit-fields">
                <input
                  autoFocus
                  dir="auto"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder={t('projectName')}
                  aria-label={t('projectName')}
                />
                <ColorPicker t={t} value={editing.color} onChange={(color) => setEditing({ ...editing, color })} />
              </div>
              <button type="submit" className="button primary small" disabled={!editing.name.trim()}><Check size={14} />{t('save')}</button>
              <button type="button" className="icon-button quiet" onClick={() => setEditing(null)} title={t('cancel')} aria-label={t('cancel')}><X size={15} /></button>
            </form>
          );
        }
        return (
          <div key={p.id} className="project-line" style={{ '--project': p.color }}>
            <span className="project-swatch" />
            <span className="project-name"><strong dir="auto">{p.name}</strong></span>
            <small>{t('accountsCount', { n: count })}</small>
            <button className="icon-button quiet" onClick={() => setEditing({ id: p.id, name: p.name, color: p.color })} title={t('edit')} aria-label={t('edit')}><Pencil size={15} /></button>
            <button className="icon-button quiet" disabled={index === 0} onClick={() => move(index, -1)} title={t('moveUp')} aria-label={t('moveUp')}><ArrowUp size={15} /></button>
            <button className="icon-button quiet" disabled={index === state.projects.length - 1} onClick={() => move(index, 1)} title={t('moveDown')} aria-label={t('moveDown')}><ArrowDown size={15} /></button>
            <button className="icon-button quiet" disabled={count > 0} title={count ? t('deleteProjectBlocked') : t('delete')} onClick={async () => setState(await api.deleteProject(p.id))}><Trash2 size={15} /></button>
          </div>
        );
      })}
      <form className="project-add" onSubmit={add}>
        <input dir="auto" value={project.name} onChange={(e) => setProject({ ...project, name: e.target.value })} placeholder={t('projectNameExample')} />
        <ColorPicker t={t} value={project.color} onChange={(color) => setProject({ ...project, color })} />
        <button className="button primary" disabled={!project.name.trim()}><Plus size={15} />{t('addProject')}</button>
      </form>
    </div>
  );
}

function Templates({ t, state, setState, onToast }) {
  const [editing, setEditing] = useState(null);
  const [html, setHtml] = useState('');
  useEffect(() => { if (editing) setHtml(editing.html || ''); }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const templates = state.templates || [];
  const save = async () => {
    try {
      setState(await api.saveTemplate({ id: editing.id, name: editing.name, subject: editing.subject || '', html }));
      onToast(t('saved'));
      setEditing(null);
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  return (
    <div className="settings-section">
      <p className="section-hint">{t('templatesHint')}</p>
      <div className="signature-list">
        {templates.map((tpl) => (
          <div key={tpl.id} className={classNames('signature-item', editing?.id === tpl.id && 'on')}>
            <button onClick={() => setEditing({ ...tpl })}><span dir="auto">{tpl.name}</span></button>
            <button className="icon-button quiet" onClick={async () => setState(await api.deleteTemplate(tpl.id))} aria-label={t('delete')}><Trash2 size={15} /></button>
          </div>
        ))}
        {!templates.length && <p className="muted empty-note">{t('noTemplates')}</p>}
        <button className="button ghost" onClick={() => setEditing({ name: '', subject: '', html: '' })}><Plus size={15} />{t('newTemplate')}</button>
      </div>
      {editing && (
        <div className="signature-editor">
          <label className="field"><span>{t('templateName')}</span><input dir="auto" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
          <label className="field"><span>{t('templateSubject')}</span><input dir="auto" value={editing.subject || ''} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} /></label>
          <RichEditor key={editing.id || 'new'} t={t} compact content={editing.html || '<p></p>'} onChange={setHtml} placeholder={t('templatePlaceholder')} onError={(m) => onToast(m, 'error')} />
          <div className="setup-actions">
            <button className="button ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
            <button className="button primary" disabled={!editing.name.trim()} onClick={save}><Check size={15} />{t('saveTemplate')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Rules({ t, state, setState, onToast }) {
  const rules = state.rules || [];
  const [editing, setEditing] = useState(null);
  const [running, setRunning] = useState(false);
  const emptyRule = () => ({
    name: '',
    enabled: true,
    projectId: 'all',
    match: 'all',
    conditions: [{ field: 'from', op: 'contains', value: '' }],
    actions: { markRead: false, flag: false, category: '', moveToRole: '' },
  });
  const save = async () => {
    try {
      setState(await api.saveRule(editing));
      onToast(t('saved'));
      setEditing(null);
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  const runNow = async () => {
    setRunning(true);
    try {
      const res = await api.applyRules();
      setState(res.state);
      onToast(t('rulesApplied', { n: res.matched }));
    } catch (error) {
      onToast(errorText(error), 'error');
    } finally {
      setRunning(false);
    }
  };
  const toggleRule = async (rule) => {
    try {
      setState(await api.saveRule({ ...rule, enabled: !rule.enabled }));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };
  return (
    <div className="settings-section">
      <p className="section-hint">{t('rulesHint')}</p>
      <div className="rules-toolbar">
        <button className="button ghost" onClick={() => setEditing(emptyRule())}><Plus size={15} />{t('newRule')}</button>
        {!!rules.length && (
          <button className="button ghost" disabled={running} onClick={runNow}>
            {running ? <LoaderCircle className="spin" size={15} /> : <Play size={15} />}{t('ruleRunNow')}
          </button>
        )}
      </div>
      {!rules.length && !editing && <p className="muted empty-note">{t('noRules')}</p>}
      {rules.map((rule) => (
        <div key={rule.id} className="project-line">
          <input type="checkbox" role="switch" checked={rule.enabled !== false} onChange={() => toggleRule(rule)} aria-label={rule.name} />
          <span className="project-name">
            <strong dir="auto">{rule.name}</strong>
          </span>
          <button className="icon-button quiet" onClick={() => setEditing(structuredClone(rule))} title={t('edit')} aria-label={t('edit')}><Pencil size={15} /></button>
          <button className="icon-button quiet" onClick={async () => setState(await api.deleteRule(rule.id))} title={t('delete')} aria-label={t('delete')}><Trash2 size={15} /></button>
        </div>
      ))}
      {editing && (
        <div className="signature-editor rule-editor">
          <div className="card-grid">
            <label className="field"><span>{t('ruleName')}</span><input dir="auto" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label className="field">
              <span>{t('ruleProject')}</span>
              <select value={editing.projectId || 'all'} onChange={(e) => setEditing({ ...editing, projectId: e.target.value })}>
                <option value="all">{t('ruleAllProjects')}</option>
                {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          </div>
          <div className="rule-conditions">
            <div className="rule-cond-head">
              <span>{t('ruleMatch')}</span>
              <select value={editing.match} onChange={(e) => setEditing({ ...editing, match: e.target.value })}>
                <option value="all">{t('ruleMatchAll')}</option>
                <option value="any">{t('ruleMatchAny')}</option>
              </select>
            </div>
            {editing.conditions.map((cond, idx) => (
              <div key={idx} className="rule-cond-row">
                <select value={cond.field} onChange={(e) => { const next = [...editing.conditions]; next[idx] = { ...cond, field: e.target.value }; setEditing({ ...editing, conditions: next }); }}>
                  <option value="from">{t('ruleField_from')}</option>
                  <option value="to">{t('ruleField_to')}</option>
                  <option value="subject">{t('ruleField_subject')}</option>
                </select>
                <select value={cond.op} onChange={(e) => { const next = [...editing.conditions]; next[idx] = { ...cond, op: e.target.value }; setEditing({ ...editing, conditions: next }); }}>
                  <option value="contains">{t('ruleOp_contains')}</option>
                  <option value="equals">{t('ruleOp_equals')}</option>
                  <option value="endsWith">{t('ruleOp_endsWith')}</option>
                </select>
                <input dir="auto" value={cond.value} placeholder={t('ruleValuePlaceholder')} onChange={(e) => { const next = [...editing.conditions]; next[idx] = { ...cond, value: e.target.value }; setEditing({ ...editing, conditions: next }); }} />
                {editing.conditions.length > 1 && (
                  <button type="button" className="icon-button quiet" onClick={() => setEditing({ ...editing, conditions: editing.conditions.filter((_, i) => i !== idx) })} aria-label={t('remove')}><X size={14} /></button>
                )}
              </div>
            ))}
            <button type="button" className="button ghost small" onClick={() => setEditing({ ...editing, conditions: [...editing.conditions, { field: 'subject', op: 'contains', value: '' }] })}><Plus size={14} />{t('addCondition')}</button>
          </div>
          <div className="rule-actions-box">
            <strong>{t('ruleActions')}</strong>
            <div className="card-grid">
              <label className="check"><input type="checkbox" checked={Boolean(editing.actions.markRead)} onChange={(e) => setEditing({ ...editing, actions: { ...editing.actions, markRead: e.target.checked } })} />{t('ruleMarkRead')}</label>
              <label className="check"><input type="checkbox" checked={Boolean(editing.actions.flag)} onChange={(e) => setEditing({ ...editing, actions: { ...editing.actions, flag: e.target.checked } })} />{t('ruleFlag')}</label>
              <label className="field">
                <span>{t('ruleCategory')}</span>
                <select value={editing.actions.category || ''} onChange={(e) => setEditing({ ...editing, actions: { ...editing.actions, category: e.target.value } })}>
                  <option value="">{t('ruleNoChange')}</option>
                  <option value="primary">{t('tab_primary')}</option>
                  <option value="promotions">{t('tab_promotions')}</option>
                  <option value="social">{t('tab_social')}</option>
                  <option value="updates">{t('tab_updates')}</option>
                </select>
              </label>
              <label className="field">
                <span>{t('ruleMove')}</span>
                <select value={editing.actions.moveToRole || ''} onChange={(e) => setEditing({ ...editing, actions: { ...editing.actions, moveToRole: e.target.value } })}>
                  <option value="">{t('ruleMoveNone')}</option>
                  <option value="archive">{t('archive')}</option>
                  <option value="trash">{t('folder_trash')}</option>
                  <option value="junk">{t('folder_junk')}</option>
                </select>
              </label>
            </div>
          </div>
          <div className="setup-actions">
            <button className="button ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
            <button className="button primary" disabled={!editing.name.trim()} onClick={save}><Check size={15} />{t('saveRule')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Security({ t, state, setState, onView, onToast }) {
  const [passphrase, setPassphrase] = useState('');
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mcp, setMcp] = useState(null);
  const s = state.settings;
  useEffect(() => { api.mcpStatus?.().then(setMcp).catch(() => {}); }, [s.mcpEnabled, s.mcpAllowDrafts]);

  const update = async (changes) => {
    const next = await api.updateSettings(changes);
    setState(next);
    api.mcpStatus?.().then(setMcp).catch(() => {});
  };

  const doExport = async () => {
    setBusy(true);
    try {
      const res = await api.exportBackup({ passphrase, includeSecrets });
      if (res) { setPassphrase(''); onToast(t('backupExported')); }
    } catch (error) {
      onToast(errorText(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    setBusy(true);
    try {
      const res = await api.importBackup({ passphrase });
      if (res) {
        setState(res.state);
        setPassphrase('');
        onToast(t('backupImported', res.summary));
      }
    } catch (error) {
      onToast(errorText(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const copyMcpConfig = async () => {
    if (!mcp) return;
    const snippet = JSON.stringify({
      mcpServers: {
        'emargy-mail': {
          url: mcp.url,
          headers: { Authorization: `Bearer ${mcp.token}` },
        },
      },
    }, null, 2);
    await api.copyText(snippet);
    onToast(t('copied'));
  };

  return (
    <div className="settings-section">
      <ul className="security-list">
        {['sec1', 'sec2', 'sec3', 'sec4', 'sec5', 'sec6', 'sec7'].map((key) => <li key={key}><ShieldCheck size={16} />{t(key)}</li>)}
      </ul>
      <p className="section-hint">{t('dataLocation')}</p>
      <div><button className="button ghost" onClick={() => onView('activity')}>{t('openActivity')}</button></div>

      <section className="settings-card security-box">
        <h3>{t('backupTitle')}</h3>
        <p className="section-hint">{t('backupHint')}</p>
        <label className="field">
          <span>{t('backupPassphrase')}</span>
          <input type="password" dir="ltr" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={includeSecrets} onChange={(e) => setIncludeSecrets(e.target.checked)} />
          {t('backupIncludeSecrets')}
        </label>
        <div className="security-actions">
          <button className="button primary" disabled={busy || passphrase.length < 8} onClick={doExport}><Download size={15} />{t('backupExport')}</button>
          <button className="button ghost" disabled={busy || passphrase.length < 8} onClick={doImport}><Upload size={15} />{t('backupImport')}</button>
        </div>
      </section>

      <section className="settings-card security-box">
        <h3>{t('mcpTitle')}</h3>
        <p className="section-hint">{t('mcpHint')}</p>
        <Toggle label={t('mcpEnable')} hint={mcp?.running ? `${t('mcpRunning')} · ${mcp.url}` : t('mcpStopped')} checked={Boolean(s.mcpEnabled)} onChange={(v) => update({ mcpEnabled: v })} />
        <Toggle label={t('mcpAllowDrafts')} hint={t('mcpAllowDraftsHint')} checked={s.mcpAllowDrafts !== false} onChange={(v) => update({ mcpAllowDrafts: v })} />
        {mcp && s.mcpEnabled && (
          <div className="mcp-details">
            <div className="mcp-line"><span>{t('mcpEndpoint')}</span><code dir="ltr">{mcp.url}</code></div>
            <div className="mcp-line"><span>{t('mcpToken')}</span><code dir="ltr">{mcp.token.slice(0, 8)}••••••••</code></div>
            <div className="security-actions">
              <button className="button ghost small" onClick={copyMcpConfig}><Copy size={14} />{t('mcpCopyConfig')}</button>
              <button className="button ghost small" onClick={async () => { setMcp(await api.mcpRotateToken()); onToast(t('saved')); }}><RefreshCw size={14} />{t('mcpRotateToken')}</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function AccountsByProject({ t, state, setState, onToast, onAddAccount }) {
  // Move an account one place up or down inside its own project.
  const move = async (account, step) => {
    const siblings = state.accounts.filter((a) => a.projectId === account.projectId);
    const target = siblings[siblings.findIndex((a) => a.id === account.id) + step];
    if (!target) return;
    const ids = state.accounts.map((a) => a.id);
    const [from, to] = [ids.indexOf(account.id), ids.indexOf(target.id)];
    [ids[from], ids[to]] = [ids[to], ids[from]];
    setState(await api.reorderAccounts(ids));
  };
  return (
    <div className="settings-section">
      {state.projects.map((project) => {
        const accounts = state.accounts.filter((a) => a.projectId === project.id);
        return (
          <section key={project.id} className="project-accounts" style={{ '--project': project.color }}>
            <header>
              <span className="project-tag">{project.name}</span>
              <small>{t('accountsCount', { n: accounts.length })}</small>
              <button className="button ghost small" onClick={() => onAddAccount(project.id)}><Plus size={14} />{t('addAccount')}</button>
            </header>
            {accounts.map((account, index) => (
              <AccountCard
                key={account.id}
                t={t}
                account={account}
                state={state}
                setState={setState}
                onToast={onToast}
                defaultOpen={state.accounts.length === 1}
                first={index === 0}
                last={index === accounts.length - 1}
                onMove={(step) => move(account, step).catch((e) => onToast(errorText(e), 'error'))}
              />
            ))}
            {!accounts.length && <p className="muted empty-note">{t('noAccountsInProject')}</p>}
          </section>
        );
      })}
    </div>
  );
}

export default function SettingsView({ t, state, setState, language, onToast, onView, onAddAccount, onSceneChanged, initialTab = 'general' }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <div className="page">
      <header className="page-head"><h1>{t('settings')}</h1></header>
      <div className="settings-layout">
        <div className="settings-tabs" role="tablist">
          {TABS.map((key) => <button key={key} role="tab" aria-selected={tab === key} className={classNames(tab === key && 'on')} onClick={() => setTab(key)}>{t(`tab_${key}`)}</button>)}
        </div>
        <div className="settings-panel">
          {tab === 'general' && <General t={t} state={state} setState={setState} language={language} onToast={onToast} />}
          {tab === 'notifications' && <Notifications t={t} state={state} setState={setState} />}
          {tab === 'appearance' && <Appearance t={t} state={state} setState={setState} onToast={onToast} onSceneChanged={onSceneChanged} />}
          {tab === 'accounts' && <AccountsByProject t={t} state={state} setState={setState} onToast={onToast} onAddAccount={onAddAccount} />}
          {tab === 'signatures' && <Signatures t={t} state={state} setState={setState} onToast={onToast} />}
          {tab === 'templates' && <Templates t={t} state={state} setState={setState} onToast={onToast} />}
          {tab === 'rules' && <Rules t={t} state={state} setState={setState} onToast={onToast} />}
          {tab === 'projects' && <Projects t={t} state={state} setState={setState} onToast={onToast} />}
          {tab === 'security' && <Security t={t} state={state} setState={setState} onView={onView} onToast={onToast} />}
        </div>
      </div>
    </div>
  );
}
