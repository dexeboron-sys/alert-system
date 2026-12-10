const path = require('path');
let fcm = null, sms = null;
try {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const admin = require('firebase-admin');
    admin.initializeApp({ credential: admin.credential.cert(require(path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT))) });
    fcm = admin.messaging();
  }
} catch (e) { console.warn('FCM disabled:', e.message); }
if (process.env.AT_API_KEY) sms = require('africastalking')({ apiKey: process.env.AT_API_KEY, username: process.env.AT_USERNAME || 'sandbox' }).SMS;

// Push first; SMS if push fails or the student prefers SMS. Every attempt is logged.
async function notify(db, student, listing, alertId, kind = 'new') {
  const title = kind === 'new' ? `New ${listing.category || 'opportunity'}: ${listing.title}` : `Closing soon: ${listing.title}`;
  const body = `Deadline ${String(listing.deadline).slice(0, 16)}. Open the app for details.`;
  const attempt = async (channel, fn) => {
    try { await fn(); await db.execute('INSERT INTO notification_log(alert_id,kind,channel,success) VALUES(?,?,?,1)', [alertId, kind, channel]); return true; }
    catch (e) { await db.execute('INSERT INTO notification_log(alert_id,kind,channel,success,error) VALUES(?,?,?,0,?)', [alertId, kind, channel, String(e.message).slice(0, 250)]); return false; }
  };
  let via = null;
  if (student.alert_channel === 'push' && student.fcm_token &&
      await attempt('push', async () => { if (!fcm) throw new Error('FCM not configured'); await fcm.send({ token: student.fcm_token, notification: { title, body }, data: { listingId: String(listing.id) } }); })) via = 'push';
  if (!via && student.phone &&
      await attempt('sms', async () => { if (!sms) throw new Error('SMS not configured'); await sms.send({ to: [student.phone], message: `${title}. ${body}` }); })) via = 'sms';
  if (via && kind === 'new') await db.execute('UPDATE alerts SET delivered_via=?, delivered_at=NOW() WHERE id=?', [via, alertId]);
  return via;
}
module.exports = { notify };
