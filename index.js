require('dotenv').config();
const express = require('express'), cors = require('cors'), mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), cron = require('node-cron');
const { notify } = require('./notify');

const db = mysql.createPool({ host: process.env.DB_HOST || 'localhost', user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'opportunity_alerts', dateStrings: true });
const app = express();
app.use(cors(), express.json(), express.static(__dirname + '/../public'));

const wrap = f => (q, r, n) => f(q, r, n).catch(e => { console.error(e); r.status(500).json({ error: 'Server error' }); });
const sign = u => jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, { expiresIn: '30d' });
const auth = (...roles) => (q, r, n) => {                       // FR8: role-based access
  try { q.user = jwt.verify((q.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET); }
  catch { return r.status(401).json({ error: 'Login required' }); }
  if (roles.length && !roles.includes(q.user.role)) return r.status(403).json({ error: 'Access denied' });
  n();
};

/* ---------- Accounts (FR1) ---------- */
app.post('/api/auth/register', wrap(async (q, r) => {
  const { name, email, phone, password, faculty, programme, year_of_study, interests } = q.body;
  if (!name || !(email || phone) || !password || password.length < 6)
    return r.status(400).json({ error: 'Name, email or phone, and a password of 6+ characters are required' });
  try {
    const [x] = await db.execute('INSERT INTO users(name,email,phone,password_hash,faculty,programme,year_of_study,interests) VALUES(?,?,?,?,?,?,?,?)',
      [name, email || null, phone || null, await bcrypt.hash(password, 10), faculty || null, programme || null, year_of_study || null, interests || null]);
    r.json({ token: sign({ id: x.insertId, role: 'student' }), role: 'student' });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') return r.status(409).json({ error: 'An account with this email or phone already exists' }); throw e; }
}));

app.post('/api/auth/login', wrap(async (q, r) => {
  const { login, password } = q.body;
  const [[u]] = await db.execute('SELECT * FROM users WHERE email=? OR phone=?', [login || '', login || '']);
  if (!u || !(await bcrypt.compare(password || '', u.password_hash))) return r.status(401).json({ error: 'Wrong login or password' });
  r.json({ token: sign(u), role: u.role, name: u.name });
}));

app.get('/api/me', auth(), wrap(async (q, r) => {
  const [[u]] = await db.execute('SELECT id,name,email,phone,role,faculty,programme,year_of_study,interests,alert_channel FROM users WHERE id=?', [q.user.id]);
  r.json(u);
}));

app.put('/api/me', auth(), wrap(async (q, r) => {                // profile + alert preferences
  const allowed = ['faculty', 'programme', 'year_of_study', 'interests', 'alert_channel', 'fcm_token', 'phone'];
  const keys = Object.keys(q.body).filter(k => allowed.includes(k));
  if (!keys.length) return r.status(400).json({ error: 'Nothing to update' });
  const prefs = keys.some(k => ['interests', 'alert_channel', 'faculty', 'year_of_study'].includes(k));
  await db.execute(`UPDATE users SET ${keys.map(k => k + '=?').join(',')}${prefs ? ',prefs_changed_at=NOW()' : ''} WHERE id=?`, [...keys.map(k => q.body[k] ?? null), q.user.id]);
  r.json({ ok: true });
}));

/* ---------- Student feed: search, bookmark, applied (FR3) ---------- */
app.get('/api/feed', auth('student'), wrap(async (q, r) => {
  await db.execute('UPDATE users SET last_active=NOW() WHERE id=?', [q.user.id]);
  const like = `%${q.query.q || ''}%`;
  const [rows] = await db.execute(`SELECT l.id,l.title,l.organisation,l.category,l.description,l.apply_url,l.deadline,l.status,a.bookmarked,a.applied
    FROM alerts a JOIN listings l ON l.id=a.listing_id WHERE a.student_id=? AND l.status IN ('Published','Closing Soon')
    AND (l.title LIKE ? OR l.organisation LIKE ? OR l.description LIKE ?) ORDER BY l.deadline`, [q.user.id, like, like, like]);
  r.json(rows);
}));

const ACTIONS = { bookmark: 'bookmarked = NOT bookmarked', applied: 'applied = NOT applied', open: 'opened_at = COALESCE(opened_at, NOW())' };
app.post('/api/feed/:id/:action', auth('student'), wrap(async (q, r) => {
  if (!ACTIONS[q.params.action]) return r.status(400).json({ error: 'Unknown action' });
  await db.execute(`UPDATE alerts SET ${ACTIONS[q.params.action]} WHERE student_id=? AND listing_id=?`, [q.user.id, q.params.id]);
  r.json({ ok: true });
}));

/* ---------- Listings: posting, verification, matching (FR5-FR9) ---------- */
async function createListing(b, source, status) {
  const [x] = await db.execute(`INSERT INTO listings(title,organisation,category,description,apply_url,deadline,eligible_faculty,eligible_level,source,partner_contact,status)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [b.title, b.organisation || null, b.category, b.description || null, b.apply_url || null, b.deadline,
    b.eligible_faculty || null, b.eligible_level || null, source, b.partner_contact || null, status]);
  return x.insertId;
}
const valid = b => b.title && ['scholarship', 'grant', 'internship', 'job'].includes(b.category) ? (b.deadline ? null : 'A deadline is required') : 'Title and a valid category are required';

async function approve(id) {                                      // publish + match + notify
  await db.execute("UPDATE listings SET status='Published', approved_at=NOW() WHERE id=?", [id]);
  const [[l]] = await db.execute('SELECT * FROM listings WHERE id=?', [id]);
  const [students] = await db.execute("SELECT * FROM users WHERE role='student' AND (? IS NULL OR LOWER(faculty)=LOWER(?)) AND (? IS NULL OR year_of_study=?)",
    [l.eligible_faculty, l.eligible_faculty, l.eligible_level, l.eligible_level]);
  for (const s of students) {
    if (s.interests && !s.interests.toLowerCase().split(',').map(x => x.trim()).includes(l.category)) continue;
    const [x] = await db.execute('INSERT IGNORE INTO alerts(student_id,listing_id) VALUES(?,?)', [s.id, id]);
    if (x.insertId) await notify(db, s, l, x.insertId, 'new');
  }
}

app.post('/api/partner/listings', wrap(async (q, r) => {          // external partners: stays Pending
  const err = valid(q.body); if (err) return r.status(400).json({ error: err });
  r.json({ id: await createListing(q.body, 'partner', 'Pending'), status: 'Pending' });
}));
app.post('/api/admin/listings', auth('officer', 'admin'), wrap(async (q, r) => {
  const err = valid(q.body); if (err) return r.status(400).json({ error: err });
  const id = await createListing(q.body, 'internal', 'Pending'); await approve(id); r.json({ id, status: 'Published' });
}));
app.get('/api/admin/listings', auth('officer', 'admin'), wrap(async (q, r) => {
  const [rows] = await db.execute('SELECT * FROM listings WHERE (? = "" OR status=?) ORDER BY created_at DESC', [q.query.status || '', q.query.status || '']);
  r.json(rows);
}));
app.post('/api/admin/listings/:id/approve', auth('officer', 'admin'), wrap(async (q, r) => { await approve(q.params.id); r.json({ ok: true }); }));
app.post('/api/admin/listings/:id/reject', auth('officer', 'admin'), wrap(async (q, r) => {
  await db.execute("UPDATE listings SET status='Rejected' WHERE id=? AND status='Pending'", [q.params.id]); r.json({ ok: true });
}));

/* ---------- Pilot statistics (Table 4.4) ---------- */
app.get('/api/admin/stats', auth('officer', 'admin'), wrap(async (q, r) => {
  const [[a]] = await db.query(`SELECT COUNT(*) sent, SUM(delivered_via='push') push, SUM(delivered_via='sms') sms, SUM(opened_at IS NOT NULL) opened,
    AVG(TIMESTAMPDIFF(SECOND,l.approved_at,a.delivered_at)) avg_seconds FROM alerts a JOIN listings l ON l.id=a.listing_id`);
  const [[l]] = await db.query("SELECT COUNT(*) n FROM listings WHERE status IN ('Published','Closing Soon','Expired')");
  const [[u]] = await db.query("SELECT COUNT(*) n, SUM(prefs_changed_at IS NOT NULL) changed, SUM(last_active > NOW() - INTERVAL 7 DAY) active FROM users WHERE role='student'");
  const pct = (x, t) => t ? Math.round(1000 * (x || 0) / t) / 10 : 0;
  r.json({ listings_published: l.n, alerts_sent: a.sent, push_pct: pct(a.push, a.sent), sms_fallback_pct: pct(a.sms, a.sent),
    avg_delivery_seconds: a.avg_seconds === null ? null : Math.round(a.avg_seconds * 10) / 10, opened_pct: pct(a.opened, a.sent),
    changed_prefs_pct: pct(u.changed, u.n), active_pct: pct(u.active, u.n) });
}));

/* ---------- Lifecycle + reminders (FR6, FR7, FR10) ---------- */
cron.schedule('*/10 * * * *', async () => {
  try {
    await db.query("UPDATE listings SET status='Expired' WHERE status IN ('Published','Closing Soon') AND deadline < NOW()");
    await db.query("UPDATE listings SET status='Closing Soon' WHERE status='Published' AND deadline < NOW() + INTERVAL 3 DAY");
    const [rows] = await db.query(`SELECT a.id aid, u.*, l.id lid, l.title, l.category, l.deadline FROM alerts a JOIN users u ON u.id=a.student_id
      JOIN listings l ON l.id=a.listing_id WHERE l.status='Closing Soon' AND a.reminded=0 AND a.applied=0`);
    for (const x of rows) {
      await notify(db, x, { id: x.lid, title: x.title, category: x.category, deadline: x.deadline }, x.aid, 'reminder');
      await db.execute('UPDATE alerts SET reminded=1 WHERE id=?', [x.aid]);
    }
  } catch (e) { console.error('cron', e.message); }
});

app.listen(process.env.PORT || 3000, () => console.log('Server running. Admin portal: /admin.html'));
