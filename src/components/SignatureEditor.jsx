import { useEffect, useMemo, useState } from 'react';
import {
  Check, Code2, Copy, ImagePlus, LayoutTemplate, Moon, Pencil, PenLine, Plus, Sun, Trash2, UserCheck, X,
} from 'lucide-react';
import RichEditor from './RichEditor';
import { sanitizeSignatureHtml } from '../emailHtml';
import { buildSignatureHtml, DEFAULT_BUILDER, isRichLayoutSignature, SIGNATURE_LAYOUTS } from '../signatureBuilder';
import { classNames } from '../lib/format';

const api = window.emargy;
const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const ACCENT_PRESETS = ['#017B66', '#175CD3', '#0E7490', '#6941C6', '#C11574', '#B54708', '#1B1F22'];

function initialModeFor(signature) {
  if (!signature) return 'builder';
  if (signature.builder) return 'builder';
  if (!signature.id && !signature.html) return 'builder';
  if (isRichLayoutSignature(signature.html)) return 'html';
  return 'visual';
}

function snippetFromHtml(html = '') {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

export default function SignatureEditor({ t, language, state, setState, onToast }) {
  const [editing, setEditing] = useState(null);
  const [mode, setMode] = useState('builder');
  const [builder, setBuilder] = useState(() => ({ ...DEFAULT_BUILDER, direction: language === 'ar' ? 'rtl' : 'ltr' }));
  const [html, setHtml] = useState('');
  const [previewTheme, setPreviewTheme] = useState('light');
  const [visualKey, setVisualKey] = useState(0);

  const openSignature = (signature) => {
    const nextMode = initialModeFor(signature);
    setEditing({ ...signature });
    setMode(nextMode);
    if (signature.builder) {
      const merged = { ...DEFAULT_BUILDER, ...signature.builder };
      setBuilder(merged);
      setHtml(signature.html || buildSignatureHtml(merged));
    } else {
      setBuilder({ ...DEFAULT_BUILDER, direction: language === 'ar' ? 'rtl' : 'ltr' });
      setHtml(signature.html || '');
    }
    setVisualKey((k) => k + 1);
  };

  const startNew = () => {
    const firstAccount = state.accounts[0];
    const project = firstAccount ? state.projects.find((p) => p.id === firstAccount.projectId) : null;
    const freshBuilder = {
      ...DEFAULT_BUILDER,
      direction: language === 'ar' ? 'rtl' : 'ltr',
      accentColor: project?.color || DEFAULT_BUILDER.accentColor,
      fullName: firstAccount?.displayName || '',
      company: project?.name || '',
      email: firstAccount?.email || '',
    };
    setEditing({ name: t('signatureDefaultName'), html: '' });
    setMode('builder');
    setBuilder(freshBuilder);
    setHtml(buildSignatureHtml(freshBuilder));
    setVisualKey((k) => k + 1);
  };

  const duplicate = async (signature) => {
    try {
      const copyName = `${signature.name} (${t('copyLabel')})`;
      setState(await api.saveSignature({
        name: copyName.slice(0, 80),
        html: signature.html || '',
        builder: signature.builder || null,
      }));
      onToast(t('saved'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  // Keep HTML synced whenever Card Builder fields change in builder mode.
  useEffect(() => {
    if (editing && mode === 'builder') {
      setHtml(buildSignatureHtml(builder));
    }
  }, [builder, editing, mode]);

  const updateBuilder = (patch) => setBuilder((current) => ({ ...current, ...patch }));

  const fillFromAccount = (accountId) => {
    const account = state.accounts.find((a) => a.id === accountId);
    if (!account) return;
    const project = state.projects.find((p) => p.id === account.projectId);
    updateBuilder({
      fullName: account.displayName || builder.fullName,
      email: account.email || builder.email,
      company: project?.name || builder.company,
      accentColor: project?.color || builder.accentColor,
    });
    if (!editing?.id && (!editing?.name || editing.name === t('signatureDefaultName'))) {
      setEditing((cur) => ({ ...cur, name: account.email.split('@')[0] || cur.name }));
    }
  };

  const pickLogo = async () => {
    try {
      const src = await api.pickImage();
      if (src) updateBuilder({ logo: src });
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const insertImageIntoHtml = async () => {
    try {
      const src = await api.pickImage();
      if (!src) return;
      const snippet = `<img src="${src}" width="120" alt="Logo" style="display:block;width:120px;height:auto;border:0;" />`;
      setHtml((cur) => (cur ? `${cur}\n${snippet}` : snippet));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const switchMode = (nextMode) => {
    if (nextMode === mode) return;
    if (nextMode === 'visual') setVisualKey((k) => k + 1);
    setMode(nextMode);
  };

  const save = async () => {
    if (!editing?.name?.trim()) return;
    try {
      const finalHtml = mode === 'builder' ? buildSignatureHtml(builder) : html;
      setState(await api.saveSignature({
        id: editing.id,
        name: editing.name.trim(),
        html: finalHtml,
        builder: mode === 'builder' ? builder : null,
      }));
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

  const copyHtml = async () => {
    try {
      await api.copyText(html);
      onToast(t('copied'));
    } catch (error) {
      onToast(errorText(error), 'error');
    }
  };

  const previewHtml = useMemo(() => sanitizeSignatureHtml(html), [html]);
  const usageCount = (sigId) => state.accounts.filter((a) => a.signatureNew === sigId || a.signatureReply === sigId).length;

  return (
    <div className="settings-section">
      <div className="settings-section-head">
        <div>
          <h2>{t('tab_signatures')}</h2>
          <p className="section-hint">{t('signaturesHint')}</p>
        </div>
        <button type="button" className="button primary small" onClick={startNew}><Plus size={15} />{t('newSignature')}</button>
      </div>

      {state.signatures.length ? (
        <div className="sig-cards">
          {state.signatures.map((signature) => {
            const used = usageCount(signature.id);
            const snippet = snippetFromHtml(signature.html);
            const active = editing?.id === signature.id;
            const kindLabel = signature.builder ? t('sigModeBuilder') : (isRichLayoutSignature(signature.html) ? 'HTML' : t('sigModeVisual'));
            return (
              <div key={signature.id} className={classNames('sig-card', active && 'on')}>
                <button type="button" className="sig-card-main" onClick={() => openSignature(signature)}>
                  <div className="sig-card-title">
                    <strong dir="auto">{signature.name}</strong>
                    <span className="sig-kind-pill">{kindLabel}</span>
                    {used > 0 && <span className="sig-usage-pill">{t('accountsCount', { n: used })}</span>}
                  </div>
                  {snippet && <small className="sig-card-snippet"><span dir="auto">{snippet}</span></small>}
                </button>
                <div className="sig-card-actions">
                  <button type="button" className="icon-button quiet" onClick={() => openSignature(signature)} title={t('edit')} aria-label={t('edit')}><Pencil size={15} /></button>
                  <button type="button" className="icon-button quiet" onClick={() => duplicate(signature)} title={t('duplicate')} aria-label={t('duplicate')}><Copy size={15} /></button>
                  <button
                    type="button"
                    className="icon-button quiet danger"
                    onClick={async () => {
                      setState(await api.deleteSignature(signature.id));
                      if (editing?.id === signature.id) setEditing(null);
                    }}
                    title={t('delete')}
                    aria-label={t('delete')}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        !editing && <p className="muted empty-note">{t('sigEmptyState')}</p>
      )}

      {editing && (
        <div className="settings-card signature-studio">
          <div className="sig-studio-head">
            <h3>{editing.id ? t('editSignature') : t('newSignature')}</h3>
            <button type="button" className="icon-button quiet" onClick={() => setEditing(null)} title={t('cancel')} aria-label={t('cancel')}><X size={16} /></button>
          </div>

          <div className="sig-top-bar">
            <label className="field sig-name-field">
              <span>{t('signatureName')}</span>
              <input dir="auto" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t('signatureDefaultName')} />
            </label>
            <div className="sig-mode-tabs segmented" role="tablist" aria-label={t('sigModeLabel')}>
              <button type="button" role="tab" aria-selected={mode === 'builder'} className={classNames(mode === 'builder' && 'on')} onClick={() => switchMode('builder')}>
                <LayoutTemplate size={14} />{t('sigModeBuilder')}
              </button>
              <button type="button" role="tab" aria-selected={mode === 'visual'} className={classNames(mode === 'visual' && 'on')} onClick={() => switchMode('visual')}>
                <PenLine size={14} />{t('sigModeVisual')}
              </button>
              <button type="button" role="tab" aria-selected={mode === 'html'} className={classNames(mode === 'html' && 'on')} onClick={() => switchMode('html')}>
                <Code2 size={14} />{t('sigModeHtml')}
              </button>
            </div>
          </div>

          {mode === 'builder' && (
            <div className="sig-builder">
              <div className="sig-builder-controls">
                <div className="sig-layouts" role="radiogroup" aria-label={t('sigLayoutLabel')}>
                  {SIGNATURE_LAYOUTS.map((layout) => (
                    <button
                      key={layout.id}
                      type="button"
                      className={classNames('sig-layout-btn', builder.layout === layout.id && 'on')}
                      onClick={() => updateBuilder({ layout: layout.id })}
                    >
                      <span className={classNames('sig-mini', `mini-${layout.id}`)} aria-hidden="true">
                        <i /><i /><i />
                      </span>
                      <span>{t(layout.labelKey)}</span>
                    </button>
                  ))}
                </div>

                <div className="sig-style-bar">
                  <div className="sig-color-group">
                    <span>{t('sigAccentColor')}</span>
                    <div className="sig-swatches">
                      {ACCENT_PRESETS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          className={classNames('sig-dot', builder.accentColor.toLowerCase() === c.toLowerCase() && 'on')}
                          style={{ background: c }}
                          onClick={() => updateBuilder({ accentColor: c })}
                          aria-label={c}
                        />
                      ))}
                      <label className="sig-color-input" title={t('customColor')}>
                        <input type="color" value={builder.accentColor} onChange={(e) => updateBuilder({ accentColor: e.target.value })} />
                      </label>
                    </div>
                  </div>

                  <div className="sig-dir-group">
                    <span>{t('sigDirection')}</span>
                    <div className="segmented">
                      <button type="button" className={classNames(builder.direction === 'ltr' && 'on')} onClick={() => updateBuilder({ direction: 'ltr' })}>LTR</button>
                      <button type="button" className={classNames(builder.direction === 'rtl' && 'on')} onClick={() => updateBuilder({ direction: 'rtl' })}>RTL</button>
                    </div>
                  </div>

                  {!!state.accounts.length && (
                    <label className="sig-autofill">
                      <span><UserCheck size={13} />{t('sigFillFromAccount')}</span>
                      <select defaultValue="" onChange={(e) => { if (e.target.value) fillFromAccount(e.target.value); e.target.value = ''; }}>
                        <option value="">{t('chooseAccount')}</option>
                        {state.accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              </div>

              <div className="sig-logo-bar">
                <div className="sig-logo-preview">
                  {builder.logo ? <img src={builder.logo} alt="" /> : <span>{t('sigNoLogo')}</span>}
                </div>
                <div className="sig-logo-controls">
                  <div className="sig-logo-btns">
                    <button type="button" className="button ghost small" onClick={pickLogo}><ImagePlus size={14} />{builder.logo ? t('changePicture') : t('sigUploadLogo')}</button>
                    {builder.logo && (
                      <button type="button" className="button ghost small danger-text" onClick={() => updateBuilder({ logo: '' })}><Trash2 size={14} />{t('removePicture')}</button>
                    )}
                  </div>
                  {builder.logo && (
                    <div className="sig-logo-sliders">
                      <label>
                        <span>{t('sigLogoSize')}: {builder.logoSize}px</span>
                        <input type="range" min="32" max="140" step="2" value={builder.logoSize} onChange={(e) => updateBuilder({ logoSize: Number(e.target.value) })} />
                      </label>
                      <div className="segmented">
                        {[['rounded', t('sigShapeRounded')], ['circle', t('sigShapeCircle')], ['square', t('sigShapeSquare')]].map(([shape, label]) => (
                          <button key={shape} type="button" className={classNames(builder.logoShape === shape && 'on')} onClick={() => updateBuilder({ logoShape: shape })}>{label}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="card-grid sig-fields-grid">
                <label className="field"><span>{t('sigFullName')}</span><input dir="auto" value={builder.fullName} onChange={(e) => updateBuilder({ fullName: e.target.value })} placeholder={t('sigFullNameHint')} /></label>
                <label className="field"><span>{t('sigJobTitle')}</span><input dir="auto" value={builder.jobTitle} onChange={(e) => updateBuilder({ jobTitle: e.target.value })} placeholder={t('sigJobTitleHint')} /></label>
                <label className="field"><span>{t('sigCompany')}</span><input dir="auto" value={builder.company} onChange={(e) => updateBuilder({ company: e.target.value })} placeholder="Emargy LLC" /></label>
                <label className="field"><span>{t('sigTagline')}</span><input dir="auto" value={builder.tagline} onChange={(e) => updateBuilder({ tagline: e.target.value })} placeholder="Websites · E-commerce · Digital Growth" /></label>
                <label className="field"><span>{t('email')}</span><input dir="ltr" value={builder.email} onChange={(e) => updateBuilder({ email: e.target.value })} placeholder="info@company.com" /></label>
                <label className="field"><span>{t('sigPhone')}</span><input dir="ltr" value={builder.phone} onChange={(e) => updateBuilder({ phone: e.target.value })} placeholder="+971 50 000 0000" /></label>
                <label className="field"><span>{t('sigWhatsApp')}</span><input dir="ltr" value={builder.whatsapp} onChange={(e) => updateBuilder({ whatsapp: e.target.value })} placeholder="+971 50 000 0000" /></label>
                <label className="field"><span>{t('sigWebsite')}</span><input dir="ltr" value={builder.website} onChange={(e) => updateBuilder({ website: e.target.value })} placeholder="emargy.com" /></label>
                <label className="field"><span>{t('sigAddress')}</span><input dir="auto" value={builder.address} onChange={(e) => updateBuilder({ address: e.target.value })} placeholder={t('sigAddressHint')} /></label>
                <label className="field"><span>LinkedIn</span><input dir="ltr" value={builder.linkedin} onChange={(e) => updateBuilder({ linkedin: e.target.value })} placeholder="linkedin.com/company/..." /></label>
                <label className="field"><span>X / Twitter</span><input dir="ltr" value={builder.twitter} onChange={(e) => updateBuilder({ twitter: e.target.value })} placeholder="x.com/..." /></label>
                <label className="field"><span>Instagram</span><input dir="ltr" value={builder.instagram} onChange={(e) => updateBuilder({ instagram: e.target.value })} placeholder="instagram.com/..." /></label>
                <label className="field wide">
                  <span>{t('sigDisclaimer')}</span>
                  <textarea dir="auto" rows={2} value={builder.disclaimer} onChange={(e) => updateBuilder({ disclaimer: e.target.value })} placeholder={t('sigDisclaimerHint')} />
                </label>
              </div>
            </div>
          )}

          {mode === 'visual' && (
            <div className="sig-visual-wrap">
              {isRichLayoutSignature(html) && (
                <p className="hint sig-visual-note">{t('sigVisualTableNote')}</p>
              )}
              <RichEditor
                key={`${editing.id || 'new'}-${visualKey}`}
                t={t}
                content={html || '<p></p>'}
                onChange={setHtml}
                placeholder={t('signaturePlaceholder')}
                onError={(m) => onToast(m, 'error')}
                className="sig-rich-editor"
              />
            </div>
          )}

          {mode === 'html' && (
            <div className="sig-html-wrap">
              <div className="sig-html-bar">
                <span className="muted">{t('sigHtmlHint')}</span>
                <div className="sig-html-actions">
                  <button type="button" className="button ghost small" onClick={insertImageIntoHtml}><ImagePlus size={14} />{t('insertImage')}</button>
                  <button type="button" className="button ghost small" onClick={copyHtml}><Copy size={14} />{t('copyHtml')}</button>
                </div>
              </div>
              <textarea
                className="sig-html-code"
                dir="ltr"
                spellCheck="false"
                rows={10}
                value={html}
                onChange={(e) => setHtml(e.target.value)}
                placeholder="<table><tr><td>...</td></tr></table>"
              />
            </div>
          )}

          {mode !== 'visual' && (
            <div className="sig-preview-box">
              <header>
                <span>{t('sigLivePreview')}</span>
                <div className="segmented">
                  <button type="button" className={classNames(previewTheme === 'light' && 'on')} onClick={() => setPreviewTheme('light')} title={t('themeLight')}><Sun size={13} />{t('themeLight')}</button>
                  <button type="button" className={classNames(previewTheme === 'dark' && 'on')} onClick={() => setPreviewTheme('dark')} title={t('themeDark')}><Moon size={13} />{t('themeDark')}</button>
                </div>
              </header>
              <div className={classNames('sig-preview-canvas', previewTheme)}>
                {previewHtml
                  ? <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
                  : <span className="muted">{t('sigPreviewEmpty')}</span>}
              </div>
            </div>
          )}

          <div className="setup-actions">
            <button type="button" className="button ghost" onClick={() => setEditing(null)}>{t('cancel')}</button>
            <button type="button" className="button primary" disabled={!editing.name?.trim()} onClick={save}><Check size={15} />{t('saveSignature')}</button>
          </div>
        </div>
      )}

      {!!state.accounts.length && (
        <section className="settings-card signature-assign">
          <div className="signature-assign-head">
            <div>
              <h3>{t('signatureAssignTitle')}</h3>
              <p className="section-hint">{t('signatureAssignHint')}</p>
            </div>
          </div>

          <div className="sig-assign-cols" aria-hidden="true">
            <span>{t('account')}</span>
            <span>{t('signatureNew')}</span>
            <span>{t('signatureReply')}</span>
          </div>

          {state.projects.map((project) => {
            const accounts = state.accounts.filter((a) => a.projectId === project.id);
            if (!accounts.length) return null;
            return (
              <div key={project.id} className="signature-assign-group" style={{ '--project': project.color }}>
                <div className="signature-assign-project">
                  <span className="project-tag">{project.name}</span>
                  <small className="muted">{t('accountsCount', { n: accounts.length })}</small>
                </div>
                <div className="signature-assign-list">
                  {accounts.map((account) => (
                    <div key={account.id} className="signature-assign-row">
                      <span className="signature-assign-email">
                        <strong dir="auto">{account.displayName || account.email}</strong>
                        <small dir="ltr">{account.email}</small>
                      </span>
                      <select
                        aria-label={`${account.email} — ${t('signatureNew')}`}
                        value={account.signatureNew || ''}
                        onChange={(e) => assign(account.id, 'signatureNew', e.target.value)}
                      >
                        <option value="">{t('noSignature')}</option>
                        {state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                      <select
                        aria-label={`${account.email} — ${t('signatureReply')}`}
                        value={account.signatureReply || ''}
                        onChange={(e) => assign(account.id, 'signatureReply', e.target.value)}
                      >
                        <option value="">{t('noSignature')}</option>
                        {state.signatures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
