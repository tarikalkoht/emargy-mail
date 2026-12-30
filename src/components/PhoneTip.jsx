import { useEffect, useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import { tipIsDue } from '../lib/phoneTip';

const api = window.emargy;
const KEY = 'emargy.phoneTip';

const read = () => { try { return localStorage.getItem(KEY); } catch { return 'done'; } };
const write = (value) => { try { localStorage.setItem(KEY, value); } catch { /* it may come once more */ } };

/** One quiet line above the contacts: the same mail is also there for the phone. */
export default function PhoneTip({ t, onOpen }) {
  const [due, setDue] = useState(false);

  useEffect(() => {
    if (!read()) write(String(Date.now()));
    const look = (status) => setDue(tipIsDue({ status, saved: read(), now: Date.now() }));
    api.phonesStatus().then(look).catch(() => {});
    return api.onPhonesChanged(look);
  }, []);

  if (!due) return null;
  const answer = () => { write('done'); setDue(false); };
  return (
    <div className="phone-tip">
      <button className="phone-tip-open" onClick={() => { answer(); onOpen(); }}>
        <Smartphone size={18} />
        <span><strong>{t('phoneTip')}</strong><small>{t('phoneTipHint')}</small></span>
      </button>
      <button className="phone-tip-close" onClick={answer} aria-label={t('phoneTipClose')} title={t('phoneTipClose')}><X size={14} /></button>
    </div>
  );
}
