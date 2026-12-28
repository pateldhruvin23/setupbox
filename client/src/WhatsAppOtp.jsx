import { useEffect, useState } from 'react';
import { api } from './api.js';

/* v10.4 WhatsApp OTP: phone + code steps for login/register, password
 * reset and profile phone verification. Email login stays the fallback;
 * when the server has no gateway/Meta configured the API returns a
 * clear 503 which is shown here. Demo mode shows the demo code. */

export const COUNTRY_CODES = [
  ['+44', 'UK +44'], ['+91', 'India +91'], ['+1', 'US/CA +1'],
  ['+971', 'UAE +971'], ['+61', 'Australia +61'], ['+65', 'Singapore +65'],
  ['+353', 'Ireland +353'], ['+49', 'Germany +49'], ['+33', 'France +33'],
];

export function PhoneFields({ countryCode, setCountryCode, phone, setPhone }) {
  return (
    <label>WhatsApp number
      <span className="wa-phone-row">
        <select aria-label="Country code" value={countryCode}
          onChange={(e) => setCountryCode(e.target.value)}>
          {COUNTRY_CODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <input inputMode="tel" autoComplete="tel-national" placeholder="7700 900123"
          value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </span>
    </label>
  );
}

/**
 * purpose: 'login' | 'reset' | 'verify'
 * onDone(data) after successful verify.
 */
export function WhatsAppOtpForm({
  purpose = 'login', onDone, showName = false, showNewPassword = false,
  requestUrl = '/api/auth/whatsapp/request', verifyUrl = '/api/auth/whatsapp/verify',
  submitLabel = 'Login with WhatsApp',
}) {
  const [countryCode, setCountryCode] = useState('+44');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [step, setStep] = useState('phone'); // phone | code
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [demoCode, setDemoCode] = useState('');
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (!cooldown) return undefined;
    const t = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const request = async (e) => {
    e?.preventDefault(); setError(''); setNotice(''); setBusy(true);
    try {
      const d = await api(requestUrl, {
        method: 'POST', body: { phone, countryCode, purpose },
        ...(purpose === 'verify' ? {} : { token: '' }),
      });
      setStep('code'); setCode('');
      setCooldown(d.resendAfterSec || 60);
      setDemoCode(d.demoCode || '');
      setNotice(d.demoCode
        ? `Demo mode — your code is ${d.demoCode} (no real WhatsApp message sent).`
        : `Code sent on WhatsApp to ${d.phoneMasked || 'your number'}. It expires in 5 minutes.`);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const verify = async (e) => {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      const d = await api(verifyUrl, {
        method: 'POST',
        body: { phone, countryCode, purpose, code, name, newPassword },
        ...(purpose === 'verify' ? {} : { token: '' }),
      });
      onDone?.(d);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  if (step === 'phone') {
    return (
      <form onSubmit={request} className="form wa-otp-form">
        {showName && (
          <label>Name (optional, for new accounts)
            <input placeholder="Your name" autoComplete="name" value={name}
              onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <PhoneFields countryCode={countryCode} setCountryCode={setCountryCode}
          phone={phone} setPhone={setPhone} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-lg full" disabled={busy}>
          {busy ? 'Sending code…' : 'Send WhatsApp code'}
        </button>
        <p className="muted small">We send a one-time code to your WhatsApp. No password needed.</p>
      </form>
    );
  }
  return (
    <form onSubmit={verify} className="form wa-otp-form">
      {notice && <p className="notice" role="status">{notice}</p>}
      <label>WhatsApp code
        <input inputMode="numeric" autoComplete="one-time-code" placeholder="123456"
          maxLength={8} value={code} required
          onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, ''))} />
      </label>
      {showNewPassword && (
        <label>New password
          <input type="password" autoComplete="new-password" required value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="8+ characters, letter + number" />
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-lg full" disabled={busy}>
        {busy ? 'Checking…' : submitLabel}
      </button>
      <div className="wa-otp-actions">
        <button type="button" className="link" disabled={busy || cooldown > 0} onClick={request}>
          {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
        </button>
        <button type="button" className="link" onClick={() => { setStep('phone'); setError(''); setNotice(''); }}>
          Use a different number
        </button>
      </div>
      {demoCode && <p className="muted small">Demo code: <strong>{demoCode}</strong></p>}
    </form>
  );
}

export function ProfilePhonePanel({ user, setUser }) {
  const [notice, setNotice] = useState('');
  const verified = user?.phoneVerified ?? user?.phone_verified;
  return (
    <section className="panel" aria-label="WhatsApp phone">
      <h2>WhatsApp phone</h2>
      {user?.phone && verified ? (
        <p className="muted">
          {user.phone} <span className="verified-badge">Verified</span>
          {' '}— you can login with a WhatsApp code and reset your password by WhatsApp.
        </p>
      ) : (
        <p className="muted small">
          Verify your WhatsApp number to login with a one-time code instead
          of a password, and to reset your password by WhatsApp.
        </p>
      )}
      {notice && <p className="notice" role="status">{notice}</p>}
      <WhatsAppOtpForm
        purpose="verify"
        requestUrl="/api/profile/phone/request"
        verifyUrl="/api/profile/phone/verify"
        submitLabel="Verify phone"
        onDone={(d) => {
          if (d.user) setUser(d.user);
          setNotice('Phone verified — WhatsApp OTP login is ready.');
        }}
      />
    </section>
  );
}
