// Sends phone push notifications through Firebase Cloud Messaging (FCM).
//
// Setup: Firebase console -> Project settings -> Service accounts ->
// "Generate new private key". That downloads a JSON file. Either:
//   - put it in the project folder and set FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json
//   - or (on the server) set FIREBASE_SERVICE_ACCOUNT_BASE64 to the file's base64 text.
// If neither is set, pushes are skipped (in-app notifications still work).
const fs = require('fs');
const path = require('path');
const { initializeApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');

let messaging = null;
let initTried = false;

function loadCredentials() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    return JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8'));
  }
  if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
    return JSON.parse(fs.readFileSync(path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH), 'utf8'));
  }
  return null;
}

function getClient() {
  if (initTried) return messaging;
  initTried = true;
  try {
    const creds = loadCredentials();
    if (!creds) {
      console.warn('Push notifications disabled: no Firebase service account configured.');
      return null;
    }
    messaging = getMessaging(initializeApp({ credential: cert(creds) }, 'crm'));
    console.log(`Push notifications enabled (Firebase project: ${creds.project_id})`);
  } catch (err) {
    console.error('Push notifications disabled, Firebase setup failed:', err.message);
  }
  return messaging;
}

// Errors that mean "this phone token is dead" (app uninstalled, logged out...).
const DEAD_TOKEN = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

// Sends one push. Returns { ok: true } or { ok: false, deadToken: boolean }.
// Never throws: a failed push must never break the actual action (e.g. assigning a ticket).
// [alarm]: rings with the app's alarm sound (channel "task_alarm", made by the app).
// [tag]: a new push with the same tag replaces the old one instead of piling up.
async function defaultSender(token, { title, body, data, alarm, tag }) {
  const client = getClient();
  if (!client) return { ok: false, deadToken: false, skipped: true };
  try {
    await client.send(alarm
      // Alarm: data only. The app's own Android code (TaskAlarmNotifier.kt) shows a
      // notification that keeps ringing until the task is accepted.
      ? {
          token,
          data: { ...data, title: String(title), body: String(body || ''), tag: String(tag || '') },
          android: { priority: 'high', ttl: 5 * 60 * 1000 }, // an old alarm is pointless: drop if undelivered for 5 min
        }
      : {
          token,
          notification: { title, body },
          data, // values must all be strings
          android: {
            priority: 'high',
            notification: { channelId: 'crm_default', sound: 'default', tag },
          },
        });
    return { ok: true };
  } catch (err) {
    return { ok: false, deadToken: DEAD_TOKEN.has(err.code), error: err.message };
  }
}

// Swappable so tests can check what would have been sent without a real Firebase.
let sender = defaultSender;
const push = {
  init: getClient, // called once at startup to check the Firebase setup
  send: (token, msg) => sender(token, msg),
  setSender: (fn) => { sender = fn || defaultSender; },
};

module.exports = push;
