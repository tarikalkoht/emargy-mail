import { useCallback, useEffect, useState } from 'react';
import { Check, LoaderCircle, Plus, ShieldAlert, Smartphone, TriangleAlert } from 'lucide-react';
import Modal from './Modal';

const api = window.emargy;
const errorText = (error) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function ago(value, language) {
  const minutes = Math.max(0, Math.round((Date.now() - value) / 60_000));
  const format = new Intl.RelativeTimeFormat(language === 'ar' ? 'ar-u-nu-latn' : 'en', { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  if (minutes < 24 * 60) return format.format(-Math.round(minutes / 60), 'hour');
  return format.format(-Math.round(minutes / 1440), 'day');
}

/** The square a phone reads; always dark on white, whatever the theme. */
function Square({ square, label }) {
  if (!square) return null;
  const size = square.size + 8;
  return (
    <svg className="pair-square" viewBox={`-4 -4 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect x="-4" y="-4" width={size} height={size} fill="#fff" />
      <path d={square.path} fill="#000" />
    </svg>
  );
}

function Countdown({ t, until }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return t('pairEnds', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` });
}

function PairDialog({ t, status, onStart, onClose, onToast }) {
  const { pairing } = status;
  const state = pairing?.state || 'connecting';
  const answer = (isSame) => api.confirmPhone(isSame).catch((e) => onToast(errorText(e), 'error'));
  let body;
  if (status.error) {
    body = <><TriangleAlert size={34} className="pair-icon bad" /><p>{t('pairNoServer')}</p></>;
  } else if (state === 'waiting') {
    body = (
      <>
        <div className="pair-window">
          <div className="pair-code">
            <Square square={pairing.square} label={t('pairPhone')} />
            <small>{t('pairCode')}</small>
            <code dir="ltr">{pairing.code.slice(0, 4)}-{pairing.code.slice(4)}</code>
          </div>
          <ol><li>{t('pairStep1')}</li><li>{t('pairStep2')}</li><li>{t('pairStep3')}</li></ol>
        </div>
        <p className="section-hint">{pairing.addresses ? t('pairNetwork') : t('pairNoNetwork')} <Countdown t={t} until={pairing.expiresAt} /></p>
        <p className="section-hint">{t('pairFirewall')}</p>
      </>
    );
  } else if (state === 'number') {
    body = (
      <>
        <div className="pair-number" dir="ltr">{pairing.number.slice(0, 2)} {pairing.number.slice(2)}</div>
        <h3>{t('pairSame')}</h3>
        <p className="section-hint">{t('pairSameHint', { name: pairing.phone })}</p>
      </>
    );
  } else if (state === 'done') {
    body = <><Check size={34} className="pair-icon good" /><h3>{t('pairDone', { name: pairing.phone })}</h3><p className="section-hint">{t('pairDoneHint')}</p></>;
  } else if (state === 'expired') {
    body = <><TriangleAlert size={34} className="pair-icon" /><h3>{t('pairExpired')}</h3><p className="section-hint">{t('pairExpiredHint')}</p></>;
  } else if (state === 'stopped') {
    body = <><ShieldAlert size={34} className="pair-icon bad" /><h3>{t('pairStopped')}</h3><p className="section-hint">{t('pairStoppedHint')}</p></>;
  } else {
    body = <><LoaderCircle size={34} className="spin pair-icon" /><p className="section-hint">{state === 'connecting' ? t('pairConnecting') : t(state === 'moving' ? 'pairMoving' : 'pairChoosing', { name: pairing.phone })}</p></>;
  }
  return (
    <Modal title={t('pairPhone')} onClose={onClose} width="560px">
      <div className="modal-body">
        <div className={state === 'waiting' ? '' : 'pair-step'} aria-live="polite">{body}</div>
        <div className="modal-actions">
          {state === 'number' && <><button className="button ghost" onClick={() => answer(false)}>{t('pairDifferent')}</button><button className="button primary" onClick={() => answer(true)}>{t('pairYes')}</button></>}
          {state === 'done' && <button className="button primary" onClick={onClose}>{t('done')}</button>}
          {(state === 'expired' || state === 'stopped') && <><button className="button ghost" onClick={onClose}>{t('cancel')}</button><button className="button primary" onClick={onStart}>{t('pairNewCode')}</button></>}
          {!['number', 'done', 'expired', 'stopped'].includes(state) && <button className="button ghost" onClick={onClose}>{t('cancel')}</button>}
        </div>
      </div>
    </Modal>
  );
}

function UnlinkDialog({ t, phone, onClose, onToast }) {
  const [gone, setGone] = useState(null);
  const [busy, setBusy] = useState(false);
  const accounts = gone?.accounts || [];
  const unlink = async () => {
    setBusy(true);
    try { setGone((await api.unlinkPhone(phone.id)).unlinked); } catch (e) { onToast(errorText(e), 'error'); }
    setBusy(false);
  };
  return (
    <Modal title={gone ? t('unlinkedPhone', { name: phone.name }) : t('unlinkAsk', { name: phone.name })} onClose={onClose}>
      <div className="modal-body">
        <p className="section-hint">{t(gone ? (accounts.length ? 'unlinkChange' : 'unlinkNothing') : 'unlinkHint')}</p>
        {gone && accounts.length > 0 && (
          <ul className="unlink-accounts">
            {accounts.map((a) => <li key={a.id}><bdi>{a.email}</bdi>{a.provider !== 'imap' && <small>{t(a.provider === 'microsoft' ? 'unlinkMicrosoft' : 'unlinkResend')}</small>}</li>)}
          </ul>
        )}
        <div className="modal-actions">
          {gone
            ? <button className="button primary" onClick={onClose}>{t('done')}</button>
            : <><button className="button ghost" onClick={onClose}>{t('cancel')}</button><button className="button ghost danger-text" disabled={busy} onClick={unlink}>{t('unlinkPhone')}</button></>}
        </div>
      </div>
    </Modal>
  );
}

export default function Phones({ t, language, onToast }) {
  const [status, setStatus] = useState(null);
  const [pairing, setPairing] = useState(false);
  const [leaving, setLeaving] = useState(null);

  useEffect(() => {
    api.phonesStatus().then(setStatus).catch(() => {});
    const off = api.onPhonesChanged(setStatus);
    // Leaving this page ends an open pairing window.
    return () => { off(); api.cancelPairing().catch(() => {}); };
  }, []);

  const start = async () => {
    try { setStatus(await api.pairPhone()); setPairing(true); } catch (e) { onToast(errorText(e), 'error'); }
  };
  const close = useCallback(() => {
    setPairing(false);
    api.cancelPairing().then(setStatus).catch(() => {});
  }, []);

  if (!status) return null;
  return (
    <div className="settings-section">
      <section className="settings-card">
        <h3>{t('linkedPhones')}</h3>
        <p className="section-hint">{t('linkedPhonesHint')}</p>
        {status.phones.map((phone) => (
          <div className="setting-row" key={phone.id}>
            <span className="phone-line"><Smartphone size={18} /><span><strong><bdi>{phone.name}</bdi></strong><small>{t('phoneSynced', { when: ago(phone.lastSync, language) })}</small></span></span>
            <button className="button ghost small danger-text" onClick={() => setLeaving(phone)}>{t('unlinkPhone')}</button>
          </div>
        ))}
        {!status.phones.length && !status.app && <p className="muted empty-note">{t('noPhones')}</p>}
        {!status.phones.length && status.app && (
          <div className="app-offer">
            <Square square={status.app.square} label={t('getAndroidApp')} />
            <div>
              <strong>{t('getAndroidApp')}</strong>
              <p className="section-hint">{t('getAndroidAppHint')}</p>
              <button className="button ghost small" onClick={() => api.openHelp('androidApp').catch((e) => onToast(errorText(e), 'error'))}>{t('openGooglePlay')}</button>
            </div>
          </div>
        )}
        {status.phones.length > 0 && <p className="section-hint phone-lost">{t('unlinkLost')}</p>}
        <div className="security-actions"><button className="button primary" onClick={start}><Plus size={15} />{t('pairPhone')}</button></div>
      </section>
      {pairing && <PairDialog t={t} status={status} onStart={start} onClose={close} onToast={onToast} />}
      {leaving && <UnlinkDialog t={t} phone={leaving} onClose={() => setLeaving(null)} onToast={onToast} />}
    </div>
  );
}
