'use strict';
/**
 * Generate a VAPID key pair for Web Push and print the env lines to paste
 * into Render / server/.env. Nothing is written to disk — keep the private
 * key secret and never commit it.
 *
 *   npm run vapid
 */
let webPush;
try {
  webPush = require('web-push');
} catch {
  console.error('web-push is not installed. Run `npm install` in server/ first.');
  process.exit(1);
}

const { publicKey, privateKey } = webPush.generateVAPIDKeys();
console.log('# Paste these into Render env vars (or server/.env). Keep the private key secret.');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=mailto:you@example.com');
