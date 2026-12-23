// وصّلها — تطبيق توصيل بورتسودان (نسخة مستقلة يملكها المالك)
// Node.js بلا مكتبات خارجية + SQLite مدمج. يعمل على Render free tier.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'wassilha.db');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS zones(id INTEGER PRIMARY KEY, name TEXT UNIQUE, tier INTEGER, market_fee INTEGER);
CREATE TABLE IF NOT EXISTS shops(id INTEGER PRIMARY KEY, name TEXT, category TEXT, zone TEXT, lat REAL, lng REAL);
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY, phone TEXT UNIQUE, pin_hash TEXT, cod_blocked INTEGER DEFAULT 0, cancellations INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS captains(id INTEGER PRIMARY KEY, phone TEXT UNIQUE, pin_hash TEXT, name TEXT, plate TEXT,
  status TEXT DEFAULT 'pending', reject_reason TEXT, wallet INTEGER DEFAULT 0,
  doc_id BLOB, doc_licence BLOB, doc_sticker BLOB, created_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, role TEXT, user_id INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, customer_id INTEGER, captain_id INTEGER,
  shop_name TEXT, origin_zone TEXT, dest_zone TEXT, items_text TEXT, address_desc TEXT,
  cust_lat REAL, cust_lng REAL, admin_location_note TEXT, admin_lat REAL, admin_lng REAL,
  delivery_fee INTEGER, fee_is_estimate INTEGER DEFAULT 0, fee_reason TEXT,
  item_price INTEGER, invoice_note TEXT, status TEXT DEFAULT 'pending_review',
  reject_reason TEXT, dispute_decision TEXT, commission INTEGER, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS price_pairs(origin_zone TEXT, dest_zone TEXT, fee INTEGER, PRIMARY KEY(origin_zone,dest_zone));
CREATE TABLE IF NOT EXISTS topups(id INTEGER PRIMARY KEY, captain_id INTEGER, amount INTEGER, image BLOB,
  status TEXT DEFAULT 'pending', reject_reason TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS wallet_tx(id INTEGER PRIMARY KEY, captain_id INTEGER, type TEXT, amount INTEGER, order_id INTEGER, note TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS feedback(id INTEGER PRIMARY KEY, role TEXT, user_id INTEGER, rating INTEGER, type TEXT,
  text TEXT, order_id INTEGER, status TEXT DEFAULT 'new', admin_reply TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY, title TEXT, body TEXT, audience TEXT DEFAULT 'all', created_at TEXT);
`);

const DEFAULTS = {
  commission_pct: '25', work_start: '8', work_end: '21', intake_paused: '0',
  captains_open: '1', min_topup: '5000', prepaid_ceiling: '100000',
  bank_account: '7888993', bank_name: 'إبراهيم عوض', whatsapp: '0128028921',
  admin_password_hash: process.env.ADMIN_PASSWORD ? hash(process.env.ADMIN_PASSWORD) : '',
};
function hash(s) { const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(s), salt, 32).toString('hex'); }
function verify(s, stored) { if (!stored || !stored.includes(':')) return false;
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(String(s), salt, 32)); }
function getSetting(k) { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k);
  return r ? r.value : (DEFAULTS[k] ?? ''); }
function setSetting(k, v) { db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v)); }
for (const [k, v] of Object.entries(DEFAULTS))
  if (!db.prepare('SELECT 1 FROM settings WHERE key=?').get(k)) setSetting(k, v);

// الأحياء وأسعار السوق الكبير المعتمدة من المالك (2026-12-21)
const ZONES = [
  ['السوق الكبير', 0, null], ['وسط المدينة', 0, 8000], ['ديم مدينة', 0, 8000], ['الكورنيش', 0, 8000], ['حي الأغاريق', 0, 8000],
  ['دبايوا', 1, 10000], ['ديم عرب', 1, 10000], ['أونقاب', 1, 10000], ['طردونا', 1, 10000], ['ديم جابر', 1, 10000],
  ['حي الشاطئ', 1, 10000], ['كوريا', 1, 10000], ['ديم سواكن', 1, 10000],
  ['سلالابات', 2, 13000], ['شقر مربع 7-9', 2, 13000], ['حي الخليج', 2, 13000], ['حي العاملين', 2, 13000],
  ['الثورات', 2, 13000], ['ديم النور', 2, 13000], ['هدل', 2, 13000], ['سلبونا', 2, 13000], ['أبو حشيش', 2, 13000],
  ['ترانسيت', 2, 13000], ['حي المطار (مربعات قريبة)', 2, 13000], ['شارع السلك (بدايته)', 2, 13000], ['حي المرغنية', 2, 13000],
  ['شقر مربع 10-17', 3, 15000], ['ولع', 3, 15000], ['القادسية', 3, 15000], ['أم القرى', 3, 15000],
  ['حي المطار (مربعات بعيدة)', 3, 15000],
  ['البر الشرقي', 1, null], ['الديوم الجنوبية', 1, null], ['الشريف والنور', 1, null],
];
const insZone = db.prepare('INSERT OR IGNORE INTO zones(name,tier,market_fee) VALUES(?,?,?)');
for (const z of ZONES) insZone.run(...z);

const SHOPS = [
  ['هارفست','مطعم'],['الشيف','مطعم'],['رويال','مطعم'],['تشوكليت هاوس','مطعم'],['بكري ماكس للفول','مطعم'],
  ['دريم','مطعم'],['الركن الهادئ','مطعم'],['كابيتانو','مطعم'],['البشائر للأسماك','مطعم'],['ديليشز','مطعم'],
  ['Burger Point','مطعم'],['الباشا','مطعم'],['ياسمين الشام','مطعم'],['الركن البلدي','مطعم'],['أو كي (حي المطار)','مطعم'],
  ['صيدلية عواض','صيدلية'],['صيدلية ابن زياد','صيدلية'],['صيدلية عبدالرحمن','صيدلية'],
  ['أبو الفاضل بلازا (الكورنيش)','مول'],['أبو الفاضل بلازا (ترانسيت)','مول'],
  ['سوبر ماركت الخيرات','سوبر ماركت'],['ماركت عبد الرحيم','سوبر ماركت'],['هلا ماركت','سوبر ماركت'],
  ['المؤتمن','سوبر ماركت'],['أبو ضراع','سوبر ماركت'],
];
if (!db.prepare('SELECT COUNT(*) c FROM shops').get().c) {
  const ins = db.prepare('INSERT INTO shops(name,category,zone) VALUES(?,?,\'السوق الكبير\')');
  for (const s of SHOPS) ins.run(...s);
}

const now = () => new Date().toISOString();
function khartoumHour() {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Khartoum', hour: 'numeric', hour12: false }).format(new Date()));
}
function isOpen() {
  if (getSetting('intake_paused') === '1') return false;
  const h = khartoumHour();
  return h >= Number(getSetting('work_start')) && h < Number(getSetting('work_end'));
}
function estimateFee(origin, dest) {
  // لا قائمة أسعار ولا تقدير تلقائي — المدير يحدد سعر التوصيل حسب المكان عند مراجعة الطلب
  return { fee: 0, estimate: 0, reason: 'يحدده المدير حسب المكان عند مراجعة الطلب' };
}

// ---------- HTTP helpers ----------
function send(res, code, obj) { const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(b); }
function readBody(req) { return new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', c => { size += c.length; if (size > 12 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { resolve({}); } });
  req.on('error', reject);
}); }
function session(req) {
  const m = (req.headers.cookie || '').match(/ws=([a-f0-9]+)/);
  if (!m) return null;
  return db.prepare('SELECT * FROM sessions WHERE token=?').get(m[1]) || null;
}
function newSession(res, role, userId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token,role,user_id,created_at) VALUES(?,?,?,?)').run(token, role, userId, now());
  res.setHeader('Set-Cookie', `ws=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60*60*24*30}`);
}
const cleanPhone = p => String(p || '').replace(/[^\d+]/g, '');
function b64img(s) { if (!s || typeof s !== 'string') return null;
  const m = s.match(/^data:image\/\w+;base64,(.+)$/); if (!m) return null;
  const buf = Buffer.from(m[1], 'base64'); return buf.length > 100 ? buf : null; }

const routes = [];
function route(method, pattern, fn) {
  const keys = [];
  const rx = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, rx, keys, fn });
}
function need(role) { return (req, res) => { const s = session(req);
  if (!s || (role && s.role !== role)) { send(res, 401, { error: 'سجّل الدخول أولًا' }); return null; } return s; }; }

// ---------- Public ----------
route('GET', '/api/meta', (req, res) => {
  send(res, 200, {
    zones: db.prepare('SELECT name FROM zones ORDER BY tier,name').all(),
    shops: db.prepare('SELECT id,name,category,zone,lat,lng FROM shops ORDER BY category,name').all(),
    open: isOpen(), work_start: getSetting('work_start'), work_end: getSetting('work_end'),
    whatsapp: getSetting('whatsapp'), captains_open: getSetting('captains_open') === '1',
    admin_setup_done: !!getSetting('admin_password_hash'),
    counters: {
      pending_captains: db.prepare("SELECT COUNT(*) c FROM captains WHERE status='pending'").get().c,
      customers: db.prepare('SELECT COUNT(*) c FROM customers').get().c,
      pending_review: db.prepare("SELECT COUNT(*) c FROM orders WHERE status='pending_review'").get().c,
    },
  });
});
route('GET', '/api/updates', (req, res) => {
  const s = session(req); const aud = s ? s.role : 'all';
  send(res, 200, db.prepare("SELECT id,title,body,audience,created_at FROM updates WHERE audience='all' OR audience=? ORDER BY id DESC").all(aud));
});
route('POST', '/api/logout', (req, res) => {
  const s = session(req); if (s) db.prepare('DELETE FROM sessions WHERE token=?').run(s.token);
  res.setHeader('Set-Cookie', 'ws=; Path=/; Max-Age=0'); send(res, 200, { ok: true });
});

// ---------- Customer (phone + PIN, no name) ----------
route('POST', '/api/customer/register', async (req, res) => {
  const { phone, pin } = await readBody(req); const p = cleanPhone(phone);
  if (p.length < 9 || String(pin || '').length < 4) return send(res, 400, { error: 'رقم هاتف صحيح ورمز سري 4 أرقام على الأقل' });
  if (db.prepare('SELECT 1 FROM customers WHERE phone=?').get(p)) return send(res, 400, { error: 'الرقم مسجل، سجّل الدخول' });
  const r = db.prepare('INSERT INTO customers(phone,pin_hash,created_at) VALUES(?,?,?)').run(p, hash(pin), now());
  newSession(res, 'customer', Number(r.lastInsertRowid)); send(res, 200, { ok: true });
});
route('POST', '/api/customer/login', async (req, res) => {
  const { phone, pin } = await readBody(req);
  const c = db.prepare('SELECT * FROM customers WHERE phone=?').get(cleanPhone(phone));
  if (!c || !verify(pin, c.pin_hash)) return send(res, 401, { error: 'الرقم أو الرمز السري غير صحيح' });
  newSession(res, 'customer', c.id); send(res, 200, { ok: true });
});
route('POST', '/api/orders', async (req, res) => {
  const s = need('customer')(req, res); if (!s) return;
  if (!isOpen()) return send(res, 403, { error: `خارج مواعيد العمل (${getSetting('work_start')} صباحًا – ${getSetting('work_end')} ليلًا)` });
  const b = await readBody(req);
  if (!b.shop_name || !b.dest_zone || !b.items_text) return send(res, 400, { error: 'حدد من أين، وحي التوصيل، وماذا تريد' });
  const origin = b.origin_zone || 'السوق الكبير';
  const est = estimateFee(origin, b.dest_zone);
  const r = db.prepare(`INSERT INTO orders(customer_id,shop_name,origin_zone,dest_zone,items_text,address_desc,cust_lat,cust_lng,delivery_fee,fee_is_estimate,fee_reason,status,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending_review',?,?)`)
    .run(s.user_id, b.shop_name, origin, b.dest_zone, b.items_text, b.address_desc || '', b.lat || null, b.lng || null,
      est.fee, est.estimate, est.reason, now(), now());
  send(res, 200, { ok: true, id: Number(r.lastInsertRowid), status: 'قيد مراجعة الإدارة' });
});
route('GET', '/api/customer/orders', (req, res) => {
  const s = need('customer')(req, res); if (!s) return;
  send(res, 200, db.prepare(`SELECT o.*, c.phone captain_phone, c.plate captain_plate FROM orders o
    LEFT JOIN captains c ON c.id=o.captain_id WHERE o.customer_id=? ORDER BY o.id DESC`).all(s.user_id));
});
function customerOrder(req, res, id) {
  const s = need('customer')(req, res); if (!s) return null;
  const o = db.prepare('SELECT * FROM orders WHERE id=? AND customer_id=?').get(id, s.user_id);
  if (!o) { send(res, 404, { error: 'طلب غير موجود' }); return null; } return o;
}
route('POST', '/api/customer/orders/:id/approve-price', async (req, res, p) => {
  const o = customerOrder(req, res, p.id); if (!o) return;
  if (o.status !== 'price_pending') return send(res, 400, { error: 'لا سعر بانتظار موافقتك' });
  db.prepare("UPDATE orders SET status='price_approved',updated_at=? WHERE id=?").run(now(), o.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/customer/orders/:id/reject-price', async (req, res, p) => {
  const o = customerOrder(req, res, p.id); if (!o) return;
  if (o.status !== 'price_pending') return send(res, 400, { error: 'لا سعر بانتظار موافقتك' });
  db.prepare("UPDATE orders SET status='accepted',item_price=NULL,updated_at=? WHERE id=?").run(now(), o.id);
  send(res, 200, { ok: true, note: 'رفضت السعر، الكابتن يتواصل معك أو يلغي دون شراء' });
});
route('POST', '/api/customer/orders/:id/cancel', async (req, res, p) => {
  const o = customerOrder(req, res, p.id); if (!o) return;
  if (['delivered', 'cancelled', 'rejected_admin'].includes(o.status)) return send(res, 400, { error: 'لا يمكن إلغاء هذا الطلب' });
  if (o.status === 'purchased') {
    db.prepare("UPDATE orders SET status='dispute',updated_at=? WHERE id=?").run(now(), o.id);
    db.prepare('UPDATE customers SET cancellations=cancellations+1 WHERE id=?').run(o.customer_id);
    return send(res, 200, { ok: true, note: 'تم الشراء بالفعل، الإلغاء الآن نزاع يقرره المدير' });
  }
  db.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE id=?").run(now(), o.id);
  send(res, 200, { ok: true });
});

// ---------- Captain ----------
route('POST', '/api/captain/apply', async (req, res) => {
  if (getSetting('captains_open') !== '1') return send(res, 403, { error: 'قبول كباتن جدد مقفول حاليًا' });
  const b = await readBody(req); const p = cleanPhone(b.phone);
  const docId = b64img(b.doc_id), docLic = b64img(b.doc_licence), docStk = b64img(b.doc_sticker);
  if (p.length < 9 || String(b.pin || '').length < 4 || !b.name || !b.plate)
    return send(res, 400, { error: 'أكمل الرقم والرمز والاسم ورقم اللوحة' });
  if (!docId || !docLic || !docStk)
    return send(res, 400, { error: 'صور إثبات الشخصية ورخصة الموتر والاستيكر إلزامية كلها' });
  if (db.prepare('SELECT 1 FROM captains WHERE phone=?').get(p)) return send(res, 400, { error: 'الرقم مسجل، سجّل الدخول' });
  const r = db.prepare(`INSERT INTO captains(phone,pin_hash,name,plate,doc_id,doc_licence,doc_sticker,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(p, hash(b.pin), b.name, b.plate, docId, docLic, docStk, now());
  newSession(res, 'captain', Number(r.lastInsertRowid));
  send(res, 200, { ok: true, status: 'pending', note: 'طلبك قيد مراجعة الإدارة' });
});
route('POST', '/api/captain/login', async (req, res) => {
  const { phone, pin } = await readBody(req);
  const c = db.prepare('SELECT * FROM captains WHERE phone=?').get(cleanPhone(phone));
  if (!c || !verify(pin, c.pin_hash)) return send(res, 401, { error: 'الرقم أو الرمز السري غير صحيح' });
  newSession(res, 'captain', c.id); send(res, 200, { ok: true, status: c.status });
});
function captainMe(req, res) {
  const s = need('captain')(req, res); if (!s) return null;
  return db.prepare('SELECT id,phone,name,plate,status,reject_reason,wallet FROM captains WHERE id=?').get(s.user_id);
}
route('GET', '/api/captain/me', (req, res) => {
  const c = captainMe(req, res); if (!c) return;
  send(res, 200, { ...c, bank_account: getSetting('bank_account'), bank_name: getSetting('bank_name'),
    min_topup: Number(getSetting('min_topup')), commission_pct: Number(getSetting('commission_pct')),
    tx: db.prepare('SELECT * FROM wallet_tx WHERE captain_id=? ORDER BY id DESC LIMIT 30').all(c.id),
    topups: db.prepare('SELECT id,amount,status,reject_reason,created_at FROM topups WHERE captain_id=? ORDER BY id DESC').all(c.id) });
});
route('GET', '/api/captain/open-orders', (req, res) => {
  const c = captainMe(req, res); if (!c) return;
  if (c.status !== 'approved') return send(res, 403, { error: 'حسابك لم يُعتمد بعد' });
  // الإشعار يُظهر «من أين» فقط — لا نوع الطلب ولا السعر ولا رقم العميل
  send(res, 200, db.prepare("SELECT id,shop_name,origin_zone,created_at FROM orders WHERE status='open' ORDER BY id").all());
});
route('POST', '/api/captain/orders/:id/accept', async (req, res, p) => {
  const c = captainMe(req, res); if (!c) return;
  if (c.status !== 'approved') return send(res, 403, { error: 'حسابك لم يُعتمد بعد' });
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(p.id);
  if (!o || o.status !== 'open') return send(res, 400, { error: 'الطلب لم يعد متاحًا' });
  const commission = Math.round(o.delivery_fee * Number(getSetting('commission_pct')) / 100);
  if (c.wallet < commission) return send(res, 403, { error: `رصيد محفظتك لا يكفي عمولة هذا المشوار (${commission})، اشحن أولًا` });
  const r = db.prepare("UPDATE orders SET status='accepted',captain_id=?,updated_at=? WHERE id=? AND status='open'").run(c.id, now(), o.id);
  if (!r.changes) return send(res, 400, { error: 'سبقك كابتن آخر' });
  send(res, 200, { ok: true });
});
route('GET', '/api/captain/my-orders', (req, res) => {
  const c = captainMe(req, res); if (!c) return;
  send(res, 200, db.prepare(`SELECT o.*, cu.phone customer_phone, cu.cod_blocked FROM orders o
    JOIN customers cu ON cu.id=o.customer_id WHERE o.captain_id=? ORDER BY o.id DESC`).all(c.id));
});
function captainOrder(req, res, id) {
  const c = captainMe(req, res); if (!c) return null;
  const o = db.prepare('SELECT * FROM orders WHERE id=? AND captain_id=?').get(id, c.id);
  if (!o) { send(res, 404, { error: 'طلب غير موجود' }); return null; } return { c, o };
}
route('POST', '/api/captain/orders/:id/price', async (req, res, p) => {
  const x = captainOrder(req, res, p.id); if (!x) return;
  const b = await readBody(req); const price = Number(b.item_price);
  if (!price || price <= 0) return send(res, 400, { error: 'أدخل سعر الطلب من المحل' });
  if (!['accepted'].includes(x.o.status)) return send(res, 400, { error: 'لا يمكن إدخال السعر الآن' });
  db.prepare("UPDATE orders SET item_price=?,status='price_pending',updated_at=? WHERE id=?").run(price, now(), x.o.id);
  const prepaid = price > Number(getSetting('prepaid_ceiling'));
  send(res, 200, { ok: true, note: prepaid ? 'مبلغ كبير: يلزم دفع مقدم من العميل قبل الشراء' : 'بانتظار موافقة العميل — لا تشترِ قبلها' });
});
route('POST', '/api/captain/orders/:id/purchased', async (req, res, p) => {
  const x = captainOrder(req, res, p.id); if (!x) return;
  const b = await readBody(req);
  if (x.o.status !== 'price_approved') return send(res, 400, { error: 'لا شراء قبل موافقة العميل على السعر داخل التطبيق' });
  db.prepare("UPDATE orders SET status='purchased',invoice_note=?,updated_at=? WHERE id=?").run(b.invoice_note || '', now(), x.o.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/captain/orders/:id/delivered', async (req, res, p) => {
  const x = captainOrder(req, res, p.id); if (!x) return;
  if (x.o.status !== 'purchased') return send(res, 400, { error: 'الطلب ليس في مرحلة التسليم' });
  const commission = Math.round(x.o.delivery_fee * Number(getSetting('commission_pct')) / 100);
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE orders SET status='delivered',commission=?,updated_at=? WHERE id=?").run(commission, now(), x.o.id);
    db.prepare('UPDATE captains SET wallet=wallet-? WHERE id=?').run(commission, x.c.id);
    db.prepare("INSERT INTO wallet_tx(captain_id,type,amount,order_id,note,created_at) VALUES(?,'commission',?,?,?,?)")
      .run(x.c.id, -commission, x.o.id, `عمولة مشوار #${x.o.id}`, now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  send(res, 200, { ok: true, commission, collect_from_customer: (x.o.item_price || 0) + x.o.delivery_fee });
});
route('POST', '/api/captain/orders/:id/cancel', async (req, res, p) => {
  const x = captainOrder(req, res, p.id); if (!x) return;
  if (x.o.status === 'purchased') {
    db.prepare("UPDATE orders SET status='dispute',updated_at=? WHERE id=?").run(now(), x.o.id);
    return send(res, 200, { ok: true, note: 'بعد الشراء: نزاع يقرره المدير، ولن تتحمل الخسارة' });
  }
  if (['delivered', 'cancelled'].includes(x.o.status)) return send(res, 400, { error: 'لا يمكن الإلغاء' });
  db.prepare("UPDATE orders SET status='open',captain_id=NULL,item_price=NULL,updated_at=? WHERE id=?").run(now(), x.o.id);
  send(res, 200, { ok: true, note: 'رجع الطلب للكباتن' });
});
route('POST', '/api/captain/topup', async (req, res) => {
  const c = captainMe(req, res); if (!c) return;
  const b = await readBody(req); const amount = Number(b.amount); const img = b64img(b.image);
  if (!amount || amount < Number(getSetting('min_topup')))
    return send(res, 400, { error: `الحد الأدنى للشحن ${getSetting('min_topup')}` });
  if (!img) return send(res, 400, { error: 'صورة إشعار تحويل بنكك إلزامية' });
  const r = db.prepare('INSERT INTO topups(captain_id,amount,image,created_at) VALUES(?,?,?,?)').run(c.id, amount, img, now());
  send(res, 200, { ok: true, id: Number(r.lastInsertRowid), note: 'بانتظار اعتماد الإدارة' });
});

// ---------- Feedback ----------
route('POST', '/api/feedback', async (req, res) => {
  const s = session(req); if (!s || s.role === 'admin') return send(res, 401, { error: 'سجّل الدخول أولًا' });
  const b = await readBody(req);
  if (!b.text) return send(res, 400, { error: 'اكتب رسالتك' });
  db.prepare('INSERT INTO feedback(role,user_id,rating,type,text,order_id,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(s.role, s.user_id, Number(b.rating) || null, b.type || 'رأي', b.text, b.order_id || null, now());
  send(res, 200, { ok: true });
});
route('GET', '/api/feedback/mine', (req, res) => {
  const s = session(req); if (!s) return send(res, 401, { error: 'سجّل الدخول أولًا' });
  send(res, 200, db.prepare('SELECT * FROM feedback WHERE role=? AND user_id=? ORDER BY id DESC').all(s.role, s.user_id));
});

// ---------- Admin (hidden; owner only) ----------
route('POST', '/api/admin/setup', async (req, res) => {
  if (getSetting('admin_password_hash')) return send(res, 400, { error: 'كلمة سر الإدارة مضبوطة بالفعل' });
  const { password } = await readBody(req);
  if (String(password || '').length < 8) return send(res, 400, { error: 'كلمة سر 8 أحرف على الأقل' });
  setSetting('admin_password_hash', hash(password));
  newSession(res, 'admin', 0); send(res, 200, { ok: true });
});
route('POST', '/api/admin/login', async (req, res) => {
  const { password } = await readBody(req);
  if (!verify(password, getSetting('admin_password_hash'))) return send(res, 401, { error: 'كلمة السر غير صحيحة' });
  newSession(res, 'admin', 0); send(res, 200, { ok: true });
});
function admin(req, res) { return need('admin')(req, res); }
route('GET', '/api/admin/overview', (req, res) => {
  if (!admin(req, res)) return;
  const q = sql => db.prepare(sql).get().c;
  const fund = db.prepare("SELECT COALESCE(SUM(amount),0) s FROM wallet_tx WHERE type IN ('commission','compensation')").get().s;
  send(res, 200, {
    pending_review: q("SELECT COUNT(*) c FROM orders WHERE status='pending_review'"),
    disputes: q("SELECT COUNT(*) c FROM orders WHERE status='dispute'"),
    pending_captains: q("SELECT COUNT(*) c FROM captains WHERE status='pending'"),
    pending_topups: q("SELECT COUNT(*) c FROM topups WHERE status='pending'"),
    new_feedback: q("SELECT COUNT(*) c FROM feedback WHERE status='new'"),
    delivered: q("SELECT COUNT(*) c FROM orders WHERE status='delivered'"),
    commission_fund: -fund,
    settings: Object.fromEntries(['commission_pct','work_start','work_end','intake_paused','captains_open','min_topup','prepaid_ceiling','bank_account','bank_name','whatsapp'].map(k => [k, getSetting(k)])),
  });
});
route('PUT', '/api/admin/settings', async (req, res) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  for (const k of ['commission_pct','work_start','work_end','intake_paused','captains_open','min_topup','prepaid_ceiling','bank_account','bank_name','whatsapp'])
    if (b[k] !== undefined) setSetting(k, b[k]);
  if (b.new_password) {
    if (!verify(b.current_password, getSetting('admin_password_hash'))) return send(res, 401, { error: 'كلمة السر الحالية غير صحيحة' });
    if (String(b.new_password).length < 8) return send(res, 400, { error: 'الجديدة 8 أحرف على الأقل' });
    setSetting('admin_password_hash', hash(b.new_password));
  }
  send(res, 200, { ok: true });
});
route('GET', '/api/admin/orders', (req, res) => {
  if (!admin(req, res)) return;
  send(res, 200, db.prepare(`SELECT o.*, cu.phone customer_phone, cu.cancellations, cu.cod_blocked,
    c.name captain_name, c.phone captain_phone FROM orders o JOIN customers cu ON cu.id=o.customer_id
    LEFT JOIN captains c ON c.id=o.captain_id ORDER BY o.id DESC LIMIT 200`).all());
});
route('POST', '/api/admin/orders/:id/approve', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(p.id);
  if (!o || o.status !== 'pending_review') return send(res, 400, { error: 'الطلب ليس قيد المراجعة' });
  const fee = Number(b.delivery_fee) || o.delivery_fee;
  if (!fee || fee <= 0) return send(res, 400, { error: 'حدد سعر التوصيل حسب المكان قبل اعتماد الطلب' });
  db.prepare(`UPDATE orders SET status='open',delivery_fee=?,fee_reason=?,admin_location_note=?,admin_lat=?,admin_lng=?,updated_at=? WHERE id=?`)
    .run(fee, b.fee_reason || o.fee_reason, b.location_note || '', b.lat || null, b.lng || null, now(), o.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/admin/orders/:id/reject', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  db.prepare("UPDATE orders SET status='rejected_admin',reject_reason=?,updated_at=? WHERE id=? AND status='pending_review'")
    .run(b.reason || 'رفضته الإدارة', now(), p.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/admin/orders/:id/dispute', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(p.id);
  if (!o || o.status !== 'dispute') return send(res, 400, { error: 'لا نزاع على هذا الطلب' });
  if (b.decision === 'compensate' && o.captain_id) {
    const amount = (o.item_price || 0) + o.delivery_fee;
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE captains SET wallet=wallet+? WHERE id=?').run(amount, o.captain_id);
      db.prepare("INSERT INTO wallet_tx(captain_id,type,amount,order_id,note,created_at) VALUES(?,'compensation',?,?,?,?)")
        .run(o.captain_id, amount, o.id, 'تعويض إلغاء بعد الشراء من صندوق العمولات', now());
      db.prepare("UPDATE orders SET status='cancelled',dispute_decision='compensate',updated_at=? WHERE id=?").run(now(), o.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  } else if (b.decision === 'resell') {
    db.prepare("UPDATE orders SET status='cancelled',dispute_decision='resell',updated_at=? WHERE id=?").run(now(), o.id);
  } else { // reject cancellation: back to purchased
    db.prepare("UPDATE orders SET status='purchased',dispute_decision='reject_cancel',updated_at=? WHERE id=?").run(now(), o.id);
  }
  if (b.block_cod) db.prepare('UPDATE customers SET cod_blocked=1 WHERE id=?').run(o.customer_id);
  send(res, 200, { ok: true });
});
route('POST', '/api/admin/customers/reset-pin', async (req, res) => {
  if (!admin(req, res)) return;
  const b = await readBody(req); const phone = cleanPhone(b.phone);
  if (phone.length < 9 || String(b.pin || '').length < 4)
    return send(res, 400, { error: 'رقم هاتف صحيح ورمز سري جديد 4 أرقام على الأقل' });
  const c = db.prepare('SELECT id FROM customers WHERE phone=?').get(phone);
  if (!c) return send(res, 404, { error: 'لا حساب عميل بهذا الرقم — سجّل حسابًا جديدًا' });
  db.prepare('UPDATE customers SET pin_hash=? WHERE id=?').run(hash(b.pin), c.id);
  db.prepare("DELETE FROM sessions WHERE role='customer' AND user_id=?").run(c.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/admin/accounts/delete', async (req, res) => {
  if (!admin(req, res)) return;
  const b = await readBody(req); const phone = cleanPhone(b.phone);
  if (phone.length < 9) return send(res, 400, { error: 'أدخل رقم الهاتف' });
  let deleted = [];
  const cu = db.prepare('SELECT id FROM customers WHERE phone=?').get(phone);
  if (cu) {
    db.prepare('DELETE FROM orders WHERE customer_id=?').run(cu.id);
    db.prepare("DELETE FROM sessions WHERE role='customer' AND user_id=?").run(cu.id);
    db.prepare('DELETE FROM customers WHERE id=?').run(cu.id);
    deleted.push('عميل');
  }
  const ca = db.prepare('SELECT id FROM captains WHERE phone=?').get(phone);
  if (ca) {
    db.prepare('UPDATE orders SET captain_id=NULL WHERE captain_id=?').run(ca.id);
    db.prepare('DELETE FROM wallet_tx WHERE captain_id=?').run(ca.id);
    db.prepare('DELETE FROM topups WHERE captain_id=?').run(ca.id);
    db.prepare("DELETE FROM sessions WHERE role='captain' AND user_id=?").run(ca.id);
    db.prepare('DELETE FROM captains WHERE id=?').run(ca.id);
    deleted.push('كابتن');
  }
  if (!deleted.length) return send(res, 404, { error: 'لا حساب عميل أو كابتن بهذا الرقم' });
  send(res, 200, { ok: true, deleted });
});
route('GET', '/api/admin/captains', (req, res) => {
  if (!admin(req, res)) return;
  send(res, 200, db.prepare('SELECT id,phone,name,plate,status,reject_reason,wallet,created_at FROM captains ORDER BY id DESC').all());
});
route('POST', '/api/admin/captains/:id/decide', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  db.prepare('UPDATE captains SET status=?,reject_reason=? WHERE id=?')
    .run(b.approve ? 'approved' : 'rejected', b.reason || '', p.id);
  send(res, 200, { ok: true });
});
route('GET', '/api/admin/topups', (req, res) => {
  if (!admin(req, res)) return;
  send(res, 200, db.prepare(`SELECT t.id,t.amount,t.status,t.reject_reason,t.created_at,c.name,c.phone
    FROM topups t JOIN captains c ON c.id=t.captain_id ORDER BY t.id DESC`).all());
});
route('POST', '/api/admin/topups/:id/decide', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  const t = db.prepare('SELECT * FROM topups WHERE id=?').get(p.id);
  if (!t || t.status !== 'pending') return send(res, 400, { error: 'طلب الشحن ليس معلقًا' });
  db.exec('BEGIN');
  if (b.approve) {
    db.prepare("UPDATE topups SET status='approved' WHERE id=?").run(t.id);
    db.prepare('UPDATE captains SET wallet=wallet+? WHERE id=?').run(t.amount, t.captain_id);
    db.prepare("INSERT INTO wallet_tx(captain_id,type,amount,note,created_at) VALUES(?,'topup',?,?,?)")
      .run(t.captain_id, t.amount, 'شحن بنكك معتمد', now());
  } else {
    db.prepare("UPDATE topups SET status='rejected',reject_reason=? WHERE id=?").run(b.reason || '', t.id);
  }
  db.exec('COMMIT');
  send(res, 200, { ok: true });
});
route('GET', '/api/admin/image/:kind/:id', (req, res, p) => {
  if (!admin(req, res)) return;
  let row;
  if (p.kind === 'topup') row = db.prepare('SELECT image img FROM topups WHERE id=?').get(p.id);
  else if (['doc_id','doc_licence','doc_sticker'].includes(p.kind))
    row = db.prepare(`SELECT ${p.kind} img FROM captains WHERE id=?`).get(p.id);
  if (!row || !row.img) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' });
  res.end(Buffer.from(row.img));
});
route('GET', '/api/admin/feedback', (req, res) => {
  if (!admin(req, res)) return;
  const rows = db.prepare('SELECT * FROM feedback ORDER BY id DESC').all();
  const rated = rows.filter(r => r.rating);
  send(res, 200, { rows, avg: rated.length ? (rated.reduce((a, r) => a + r.rating, 0) / rated.length).toFixed(2) : null });
});
route('POST', '/api/admin/feedback/:id/reply', async (req, res, p) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  db.prepare('UPDATE feedback SET admin_reply=?,status=? WHERE id=?').run(b.reply || '', b.status || 'done', p.id);
  send(res, 200, { ok: true });
});
route('POST', '/api/admin/updates', async (req, res) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  if (!b.title) return send(res, 400, { error: 'عنوان التحديث مطلوب' });
  db.prepare('INSERT INTO updates(title,body,audience,created_at) VALUES(?,?,?,?)')
    .run(b.title, b.body || '', b.audience || 'all', now());
  send(res, 200, { ok: true });
});
route('DELETE', '/api/admin/updates/:id', (req, res, p) => {
  if (!admin(req, res)) return;
  db.prepare('DELETE FROM updates WHERE id=?').run(p.id); send(res, 200, { ok: true });
});
route('POST', '/api/admin/shops', async (req, res) => {
  if (!admin(req, res)) return;
  const b = await readBody(req);
  db.prepare('INSERT INTO shops(name,category,zone,lat,lng) VALUES(?,?,?,?,?)')
    .run(b.name, b.category || 'محل', b.zone || 'السوق الكبير', b.lat || null, b.lng || null);
  send(res, 200, { ok: true });
});
route('GET', '/api/admin/export', (req, res) => {
  if (!admin(req, res)) return;
  const dump = {};
  for (const t of ['zones','shops','customers','captains','orders','price_pairs','topups','wallet_tx','feedback','updates','settings'])
    dump[t] = db.prepare(`SELECT * FROM ${t}`).all().map(r => {
      const o = { ...r };
      for (const k of Object.keys(o)) if (Buffer.isBuffer(o[k]) || o[k] instanceof Uint8Array) o[k] = '[image]';
      if (o.pin_hash) o.pin_hash = '[hidden]';
      if (t === 'settings' && o.key === 'admin_password_hash') o.value = '[hidden]';
      return o;
    });
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename=wassilha-export.json' });
  res.end(JSON.stringify(dump, null, 2));
});
route('GET', '/api/admin/export-db', (req, res) => {
  if (!admin(req, res)) return;
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=wassilha.db' });
  fs.createReadStream(DB_PATH).pipe(res);
});

// ---------- Static ----------
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css',
  '.jpg':'image/jpeg', '.png':'image/png', '.json':'application/json', '.webmanifest':'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.rx);
      if (m) { const p = {}; r.keys.forEach((k, i) => p[k] = decodeURIComponent(m[i + 1]));
        return await r.fn(req, res, p); }
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'غير موجود' });
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.join(__dirname, 'public', path.normalize(file));
    if (!full.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  } catch (e) { console.error(e); send(res, 500, { error: 'خطأ في الخادم' }); }
});
server.listen(PORT, () => console.log(`وصّلها تعمل على المنفذ ${PORT}`));
