import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api.js';

/* v11.4.0 legal pages: /terms /privacy /cookies — plain English,
 * Telnexa-tailored. Contact email comes from the server
 * (CONTACT_EMAIL env) or Admin → Global settings support email;
 * until set, a clear placeholder is shown. */
export const LEGAL_UPDATED = '30 December 2026';

function useContactEmail() {
  const [email, setEmail] = useState('');
  useEffect(() => {
    api('/api/legal').then((d) => setEmail(d.contactEmail || '')).catch(() => {});
  }, []);
  return email;
}

function Contact({ email }) {
  if (email) return <a href={`mailto:${email}`}>{email}</a>;
  return <em>[contact email to be added — set CONTACT_EMAIL on the server]</em>;
}

const PAGES = {
  terms: {
    title: 'Terms & Conditions',
    intro: 'Welcome to Telnexa. These terms are the agreement between you and Telnexa when you use the website, TV view, phone remote and channel tools. Please read them — they are written in plain English.',
    sections: [
      ['1. What Telnexa is', [
        'Telnexa lets you design your own TV channels from videos, watch them on a TV screen or phone, and control playback with your phone as a remote. Channels can be private or shared in the Channel Store.',
        'Telnexa is a player and organiser. Most videos are played through YouTube embeds or direct links provided by channel owners — Telnexa does not host or own those videos.',
      ]],
      ['2. Your account', [
        'You need an account to create channels, use the remote and watch your line-up. Keep your password and Studio/Advertise PIN private — activity on your account is your responsibility.',
        'Give a real email address so we can verify your account, send password resets and warn you about new-device sign-ins. One person should not create accounts to evade a ban or limits.',
        'You can delete your account any time in Profile. Deleting removes your account, channels and TVs.',
      ]],
      ['3. Content and rights — your responsibility', [
        'Only add videos and images you have the right to use: your own uploads, official channels, or links the rights holder allows to be embedded or shared. Do not add pirated movies, copied streams, or content that infringes copyright or other rights.',
        'YouTube videos play under YouTube’s own terms. If a video is removed, region-blocked or embedding is disabled by its owner, it may stop playing on Telnexa — that is outside our control.',
        'By publishing a public channel, logo or image you give Telnexa permission to display it on the service (including the Store, guide and share pages). You keep ownership of your content.',
      ]],
      ['4. Acceptable use', [
        'Do not: break the law; upload illegal, hateful, harassing or sexual content involving minors; spam; scrape or overload the service; try to break security, rate limits or other users’ accounts; impersonate others; or use Telnexa to distribute malware.',
        'We may remove channels or content, and suspend or ban accounts, that break these rules — with or without notice where the breach is serious.',
      ]],
      ['5. Premium, offers and advertising', [
        'Premium unlocks extra features (for example background play where the device allows it). Prices, trial or promo terms are shown before you pay. Promo codes can expire or be withdrawn if misused.',
        'Free accounts may see ads and homepage offers. Advertisers are responsible for their ad content and landing pages; an ad on Telnexa is not an endorsement.',
        'If a payment fails or is refunded, Premium or ad delivery may stop. Nothing in these terms limits your statutory consumer rights.',
      ]],
      ['6. Availability', [
        'We aim to keep Telnexa running, but the service is provided “as is” and may be unavailable during maintenance, hosting or database outages, or third-party failures (for example YouTube). Features may change or be removed.',
        'To the extent allowed by law, Telnexa is not liable for indirect losses, lost content, or a video becoming unavailable. Keep your own copies of anything important.',
      ]],
      ['7. Copyright complaints and takedown', [
        'If you believe content on Telnexa infringes your rights, contact us with: your name and contact details, a link to the Telnexa channel/page, identification of the work, and a statement that you are the rights holder or authorised to act. We will review and remove infringing material where appropriate.',
      ]],
      ['8. Changes and governing law', [
        'We may update these terms; the “last updated” date will change and continued use means you accept the new version. Material changes will be highlighted in the app where practical.',
        'These terms are governed by the law of England and Wales, and the courts of England and Wales have jurisdiction, without affecting consumer rights where you live.',
      ]],
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    intro: 'This policy explains what personal data Telnexa collects, why, and your choices. Telnexa is a small service; we collect the minimum needed to run your TV, channels and account.',
    sections: [
      ['1. What we collect', [
        'Account data: email, display name, avatar, hashed password (never plain text), email-verification state, and an optional hashed Studio/Advertise PIN.',
        'Your content and settings: channels, shows/playlists you add, logos and images you upload, reminders, theme and notification preferences, TVs you pair and remote permissions.',
        'Usage and device data: sign-in times, device type (for example “iPhone Safari”), a masked IP address and country where available, playback/analytics events (what played, for how long), and security events such as failed sign-ins and rate-limit hits.',
        'Staff accounts only: employee profile, rota, leave, clock-in records and — if face clock-in is enabled for you — a face descriptor (a mathematical template, not a photo).',
        'Payments: handled by Stripe. Telnexa does not store your full card number.',
      ]],
      ['2. Why we use it', [
        'To run the service: sign-in, TV/remote sync, guide and catch-up, Store, reminders and notifications you enable.',
        'To keep accounts safe: new-device warnings, PIN lockout, rate limiting, fraud and abuse prevention, and admin audit logs.',
        'To improve Telnexa: aggregated viewing and feature statistics. We do not sell your personal data.',
      ]],
      ['3. Where data lives', [
        'Account and channel data is stored in our PostgreSQL database. Uploaded images may be stored in Cloudflare R2 object storage (images only — videos stay as YouTube/direct links) and served from a public image URL, so do not upload private images as logos/avatars.',
        'Service providers we rely on include our hosting (Vercel/Lightsail), database provider, email provider (for verification, resets and security notices), Stripe for payments, and YouTube/Google for embedded video — each processes data under its own terms. Embedded YouTube videos may set YouTube cookies (see Cookies page).',
      ]],
      ['4. How long we keep it', [
        'While your account exists. Analytics, audit and announcement records are cleaned up on a retention schedule (for example analytics around 90 days, audit around 180 days). Deleting your account deletes your account, channels and TVs; backups and logs may take a short time to clear.',
      ]],
      ['5. Your rights', [
        'Under UK GDPR you can ask for access to, correction or deletion of your personal data, and object to or restrict some processing. Contact us and we will respond within the legal timeframe. You can also complain to the UK Information Commissioner’s Office (ICO).',
        'You control notifications, captions and profile details in Profile, and can sign out everywhere if you think someone else has access.',
      ]],
      ['6. Children and security', [
        'Telnexa is not directed at children under 13; a parent or guardian should supervise younger viewers and use the kids/party lock features where helpful.',
        'We use HTTPS, hashed passwords/PINs, security headers, rate limiting and access controls. No system is perfectly secure — use a strong, unique password.',
      ]],
    ],
  },
  cookies: {
    title: 'Cookies & Storage',
    intro: 'Telnexa uses a small amount of browser storage to work. We do not use advertising trackers of our own.',
    sections: [
      ['1. What we store in your browser', [
        'Sign-in token and cached profile (so you stay signed in), device ID (so your phone remote and new-device warnings work), theme/accessibility preferences, cached guide/channel data for fast loading, and service-worker cache for the app shell. This is localStorage/sessionStorage and cache storage rather than classic cookies.',
        'Clearing site data in your browser removes all of it and signs you out.',
      ]],
      ['2. Third parties', [
        'Embedded YouTube players may set YouTube/Google cookies and collect viewing data under Google’s policies, especially when you press play. Google Fonts is loaded for typography. Stripe may set cookies during checkout.',
        'Because the YouTube embed is core to playback, blocking those cookies in your browser may stop some videos playing.',
      ]],
      ['3. Your choices', [
        'Use your browser settings to block or clear cookies/storage, use private browsing, or sign out. Essential storage above is needed for sign-in and the remote to function.',
      ]],
    ],
  },
};

export default function LegalPage({ kind }) {
  const page = PAGES[kind] || PAGES.terms;
  const email = useContactEmail();
  useEffect(() => { document.title = `${page.title} — Telnexa`; }, [page.title]);
  return (
    <main className="page narrow page-in legal-page">
      <p className="eyebrow">Telnexa legal</p>
      <h1>{page.title}</h1>
      <p className="muted legal-updated">Last updated: {LEGAL_UPDATED}</p>
      <nav className="legal-tabs" aria-label="Legal pages">
        <Link to="/terms" className={kind === 'terms' ? 'on' : ''}>Terms &amp; Conditions</Link>
        <Link to="/privacy" className={kind === 'privacy' ? 'on' : ''}>Privacy Policy</Link>
        <Link to="/cookies" className={kind === 'cookies' ? 'on' : ''}>Cookies</Link>
      </nav>
      <p className="legal-intro">{page.intro}</p>
      {page.sections.map(([heading, paras]) => (
        <section key={heading} className="legal-section">
          <h2>{heading}</h2>
          {paras.map((t) => <p key={t.slice(0, 40)}>{t}</p>)}
        </section>
      ))}
      <section className="legal-section">
        <h2>Contact</h2>
        <p>Questions, privacy requests or copyright/takedown notices: <Contact email={email} /></p>
      </section>
    </main>
  );
}
