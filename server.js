// وصّلها — توصيل بورتسودان. خادم Node (مكتبة pg وحدها لقاعدة Postgres).
// الحفظ الأساسي: قاعدة Postgres عند ضبط DATABASE_URL (إضافة EthioDeploy المجانية
// تحقنه تلقائيًا)؛ البيانات كلها صف JSON واحد في جدول wassilha_kv.
// ملف JSON داخل DATA_DIR يبقى نسخة احتياطية/بديلة عاملة إن غاب DATABASE_URL
// (Bonto/Railway/محليًا)، ولا يُعتمد عليه وحده على استضافة بلا قرص ثابت.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || process.env.SERVER_PORT || 3000; 
// مفتاح فتح الطلبات: مغلق افتراضيًا (مرحلة التسجيلات). لإعادة فتح الطلبات اضبط ORDERS_OPEN=1 في بيئة الخادم وأعد تشغيله. 
const ORDERS_OPEN = process.env.ORDERS_OPEN === '1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const PRIVATE_DIR = path.join(__dirname, 'private');
// صفحة الإدارة منفصلة تمامًا: لا تُخدم إلا عبر هذا المسار السري غير المعلن،
// ولا يظهر في الواجهة العامة. دخول الإدارة وواجهاتها البرمجية تشترط بوابة هذا المسار.
const ADMIN_PATH = process.env.ADMIN_PATH
  ? '/' + String(process.env.ADMIN_PATH).replace(/^\/+/, '')
  : '/admin-disabled-' + crypto.randomBytes(16).toString('hex');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}

const DEFAULT_SETTINGS = {
  commissionPct: 25, minTopup: 5000, advanceCap: 50000,
  paused: false, captainsOpen: true,
  bankakNumber: '', bankakName: '',
  openHour: 8, closeHour: 21, whatsapp: '0963694005'
};
let db;
const DB_BACKUP = DB_FILE + '.bak';
// مدة الجلسة 30 يومًا لكل الأدوار، وتتجدد تلقائيًا أثناء الاستعمال (انظر auth)
const SESSION_TTL = 30 * 864e5;
function normalizeDb(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  for (const k of ['admins','customers','captains','orders','topups','walletTx','notifications','sessions','audit','declines','adminShifts'])
    if (!Array.isArray(d[k])) d[k] = [];
  // الجلسات محفوظة في قاعدة البيانات نفسها فتبقى بعد إعادة تشغيل الخادم؛
  // نظّف المنتهية فقط عند الإقلاع
  const t = Date.now();
  d.sessions = d.sessions.filter(x => x && x.tokenHash && x.expiresAt > t);
  d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
  if (d.settings.whatsapp === '0128028921') d.settings.whatsapp = '0963694005'; // ترحيل رقم واتساب العمل
  // ترحيل: أول مدير هو المالك، والباقون مديرون بصلاحيات محدودة بفترة الدوام افتراضيًا
  d.admins.forEach((a, i) => normalizeAdmin(a, i === 0));
  d.seq = d.seq || 1000;
  return d;
}
function loadDbFile() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch {
    // إن تلف الملف الرئيسي أو غاب، ارجع لآخر نسخة احتياطية بدل البدء من الصفر
    try { raw = JSON.parse(fs.readFileSync(DB_BACKUP, 'utf8')); }
    catch { raw = null; }
  }
  return normalizeDb(raw);
}
function loadDb() { db = loadDbFile(); }
function saveDbFile() {
  const tmp = DB_FILE + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(db)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, DB_FILE);
  // ثبّت اسم الملف على القرص حتى لا تضيع آخر كتابة (ومنها الجلسات) عند توقف مفاجئ
  try { const dfd = fs.openSync(DATA_DIR, 'r'); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } } catch {}
  try { fs.copyFileSync(DB_FILE, DB_BACKUP); } catch {}
}

// ---------- حفظ Postgres (EthioDeploy) عبر مكتبة pg ----------
// EthioDeploy يحقن DATABASE_URL تلقائيًا عند إضافة قاعدة Postgres، والقاعدة على
// شبكة خاصة فلا حاجة لخيارات SSL؛ إن حمل الرابط sslmode=require فعّلنا SSL.
// البيانات كلها صف JSON واحد (k='db') ونسختها السابقة في صف k='db.bak'.
const DATABASE_URL = String(process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
const REMOTE = !!DATABASE_URL;
let storageMode = REMOTE ? 'postgres' : 'file';
let remoteReady = false;      // لا كتابة بعيدة قبل نجاح التحميل الأول (حماية من مسح البيانات)
let lastFlushed = null;       // آخر نسخة وصلت القاعدة، تُحفظ في db.bak عند الكتابة التالية
let flushTimer = null, flushing = false, flushAgain = false;
let pgPool = null;
function getPool() {
  if (pgPool) return pgPool;
  const { Pool } = require('pg'); // تُحمَّل عند الحاجة فقط: وضع الملف يعمل دونها
  const cfg = {
    connectionString: DATABASE_URL,
    max: 2,                        // ذاكرة الخطة المجانية 256MB: اتصالان يكفيان
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  };
  if (/[?&]sslmode=(require|verify-ca|verify-full)/.test(DATABASE_URL))
    cfg.ssl = { rejectUnauthorized: false };
  pgPool = new Pool(cfg);
  pgPool.on('error', e => console.error('postgres pool error:', e.message));
  return pgPool;
}
async function remoteLoad() {
  const pool = getPool();
  await pool.query('CREATE TABLE IF NOT EXISTS wassilha_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at BIGINT NOT NULL)');
  const r = await pool.query("SELECT v FROM wassilha_kv WHERE k = 'db'");
  if (!r.rows.length) return null;
  return JSON.parse(r.rows[0].v);
}
async function flushRemote() {
  if (!REMOTE || !remoteReady) return false;
  if (flushing) { flushAgain = true; return true; }
  flushing = true;
  try {
    do {
      flushAgain = false;
      const snapshot = JSON.stringify(db);
      let ok = false, delay = 1000;
      for (let attempt = 0; attempt < 5 && !ok; attempt++) {
        let client;
        try {
          client = await getPool().connect();
          await client.query('BEGIN');
          if (lastFlushed && lastFlushed !== snapshot)
            await client.query(
              "INSERT INTO wassilha_kv(k,v,updated_at) VALUES('db.bak',$1,$2) " +
              "ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at",
              [lastFlushed, Date.now()]);
          await client.query(
            "INSERT INTO wassilha_kv(k,v,updated_at) VALUES('db',$1,$2) " +
            "ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at",
            [snapshot, Date.now()]);
          await client.query('COMMIT');
          ok = true;
        } catch (e) {
          console.error('postgres flush failed:', e.message);
          if (client) { try { await client.query('ROLLBACK'); } catch {} }
          if (attempt < 4) { await new Promise(r => setTimeout(r, delay)); delay *= 2; }
        } finally { if (client) client.release(); }
      }
      if (!ok) { // أعد المحاولة لاحقًا دون إيقاف التطبيق؛ النسخة المحلية محفوظة
        clearTimeout(flushTimer);
        flushTimer = setTimeout(() => { flushRemote().catch(() => {}); }, 30000);
        return false;
      }
      lastFlushed = snapshot;
    } while (flushAgain);
    return true;
  } finally { flushing = false; }
}
function scheduleFlush() {
  if (!REMOTE || !remoteReady) return;
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flushRemote().catch(e => console.error(e)); }, 250);
}
function saveDb() {
  // الملف المحلي نسخة احتياطية دائمًا؛ على استضافة بلا قرص ثابت قد تفشل كتابته فلا نوقف التطبيق
  try { saveDbFile(); } catch (e) { if (!REMOTE) throw e; }
  scheduleFlush();
}
async function initDb() {
  loadDb();
  if (!REMOTE) { saveDb(); return; }
  // القاعدة قد تستيقظ ببطء عند أول اتصال بعد نوم التطبيق: أعد المحاولة قبل الاستسلام
  let remote = undefined, delay = 1000;
  for (let attempt = 0; attempt < 6 && remote === undefined; attempt++) {
    try { remote = await remoteLoad(); }
    catch (e) {
      console.error('postgres load failed:', e.message);
      if (attempt < 5) { await new Promise(r => setTimeout(r, delay)); delay = Math.min(delay * 2, 15000); }
    }
  }
  if (remote === undefined) {
    // لم تصل القاعدة: اعمل بالملف المحلي ولا تكتب بعيدًا أبدًا حتى لا تمسح بيانات قائمة
    storageMode = 'file-fallback';
    console.error('WARNING: postgres unreachable, running on local file only; remote writes disabled');
    try { saveDbFile(); } catch {}
    return;
  }
  remoteReady = true;
  if (remote) {
    db = normalizeDb(remote);
    lastFlushed = JSON.stringify(db);
    try { saveDbFile(); } catch {}
  } else {
    // قاعدة فارغة: ازرعها من الملف المحلي إن وجد، وإلا ابدأ فارغًا لاستيراد الإنتاج
    await flushRemote();
  }
  console.log('storage: postgres ready, captains=' + db.captains.length + ' customers=' + db.customers.length);
}
// ---------- صلاحيات الإدارة: مستويات قابلة للتوسع يتحكم فيها المالك ----------
// accessLevel: 'owner' مالك | 'shift' محدود بفترة الدوام (افتراضي) | 'full' كاملة | 'custom' خيارات فردية
// permissions: dataScope 'shift'|'all' + مفاتيح فردية يمكن منحها/سحبها لاحقًا دون إعادة بناء
function presetPerms(level) {
  if (level === 'full' || level === 'owner')
    return { dataScope: 'all', settings: true, summary: true, manageAdmins: true, accountTools: true, audit: true };
  return { dataScope: 'shift', settings: false, summary: false, manageAdmins: false, accountTools: false, audit: false };
}
function normalizeAdmin(a, isFirst) {
  if (isFirst || a.accessLevel === 'owner') { a.accessLevel = 'owner'; a.permissions = presetPerms('owner'); }
  else {
    if (!['shift', 'full', 'custom'].includes(a.accessLevel)) a.accessLevel = 'shift';
    a.permissions = { ...presetPerms(a.accessLevel === 'custom' ? 'shift' : a.accessLevel), ...(a.permissions || {}) };
    if (!['shift', 'all'].includes(a.permissions.dataScope)) a.permissions.dataScope = 'shift';
  }
  return a;
}
const isOwner = u => !!u && u.accessLevel === 'owner';
const adminPerms = u => isOwner(u) ? presetPerms('owner') : (u.permissions || presetPerms('shift'));
const pubAdmin = a => ({ id: a.id, name: a.name, phone: a.phone, accessLevel: a.accessLevel,
  permissions: adminPerms(a), createdAt: a.createdAt });
const nextId = () => ++db.seq;
const now = () => Date.now();

// ---------- أدوات ----------
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
function normDigits(s) {
  return String(s ?? '').replace(/[٠-٩]/g, d => AR_DIGITS.indexOf(d)).replace(/[\s-]/g, '');
}
function normPhone(s) {
  let p = normDigits(s);
  if (p.startsWith('+249')) p = '0' + p.slice(4);
  if (p.startsWith('249') && p.length === 12) p = '0' + p.slice(3);
  return p;
}
const validPhone = p => /^0\d{9}$/.test(p);
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pin, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }).toString('hex');
  return salt + ':' + hash;
}
function checkPin(pin, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const calc = crypto.scryptSync(pin, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function makeSession(role, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const sess = { id: nextId(), role, userId, tokenHash: sha(token), createdAt: now(), lastSeenAt: now(), expiresAt: now() + SESSION_TTL };
  db.sessions.push(sess);
  if (role === 'admin') {
    const a = db.admins.find(x => x.id === userId);
    db.adminShifts.push({ id: nextId(), adminId: userId, adminName: a ? a.name : '',
      sessionId: sess.id, startedAt: sess.createdAt, endedAt: null });
  }
  return token;
}
function auth(req) {
  const m = /^Bearer\s+(.+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = db.sessions.find(x => x.tokenHash === sha(m[1]) && x.expiresAt > now());
  if (!s) return null;
  // تجديد منزلق: من يستعمل التطبيق لا يُطرد أبدًا؛ إذا بقي أقل من نصف المدة
  // مُدّت الجلسة 30 يومًا من الآن وحُفظت. createdAt لا يتغير (نطاق دوام المدير المحدود)
  if (s.expiresAt - now() < SESSION_TTL / 2) {
    s.expiresAt = now() + SESSION_TTL; s.lastSeenAt = now(); saveDb();
  }
  const coll = { admin: db.admins, customer: db.customers, captain: db.captains }[s.role];
  const user = coll && coll.find(u => u.id === s.userId);
  return user ? { role: s.role, user, session: s } : null;
}
function audit(actor, action, detail, actorUser) {
  db.audit.push({ id: nextId(), at: now(), actor, action, detail: String(detail || '').slice(0, 300),
    actorId: actorUser ? actorUser.id : null, actorName: actorUser ? (actorUser.name || actor) : actor });
  if (db.audit.length > 2000) db.audit = db.audit.slice(-2000);
}
const auditAdmin = (me, action, detail) => audit(me.user.name || 'الإدارة', action, detail, me.user);
// نطاق رؤية المدير: null = كل البيانات، أو نافذة دوامه الحالي (من دخوله حتى الآن)
function scopeFrom(me) {
  if (!me || me.role !== 'admin' || adminPerms(me.user).dataScope === 'all') return null;
  return me.session.createdAt;
}
const inScope = (me, ts) => { const f = scopeFrom(me); return f === null || (ts || 0) >= f; };
const canAdmin = (me, perm) => me.role === 'admin' && !!adminPerms(me.user)[perm];
function notify(role, userId, type, text, orderId) {
  db.notifications.push({ id: nextId(), role, userId: userId || null, type, text, orderId: orderId || null, at: now(), readBy: [] });
}
function notifyAdmins(type, text, orderId) { notify('admin', null, type, text, orderId); }
function khartoumHour() {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Khartoum', hour: 'numeric', hour12: false }).format(new Date())) % 24;
}
function isOpen() {
  if (process.env.WASSILHA_TEST === '1') return true;
  const h = khartoumHour(), s = db.settings;
  return !s.paused && h >= s.openHour && h < s.closeHour;
}
// فحص صورة ببصمة الملف لا بالامتداد
function checkImage(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length < 100 || buf.length > 3 * 1024 * 1024) return null;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return (isPng || isJpg || isWebp) ? dataUrl : null;
}
const NEIGHBORHOODS = ['السوق الكبير','وسط المدينة','ديم مدينة','الكورنيش','الأغاريق','البر الشرقي','الديوم الجنوبية','الشريف والنور','دبايوا','ديم عرب','أونقاب','طردونا','ديم جابر','حي الشاطئ','كوريا','ديم سواكن','سلالاب','شقر','الخليج','العاملين','الثورة','ديم النور','هدل','سلبونا','أبو حشيش','ترانسيت','حي المطار','شارع السلك','المرغنية','ولع','القادسية','أم القرى'];
// اقتراحات أماكن الاستلام كما كانت في النسخ السابقة (مطاعم وصيدليات ومولات وسوبر ماركت)؛
// العميل يختار منها أو يكتب مكانه بنفسه إن لم يجده
const SHOP_SUGGESTIONS = [
  ['هارفست','مطعم'],['الشيف','مطعم'],['رويال','مطعم'],['تشوكليت هاوس','مطعم'],['بكري ماكس للفول','مطعم'],
  ['دريم','مطعم'],['الركن الهادئ','مطعم'],['كابيتانو','مطعم'],['البشائر للأسماك','مطعم'],['ديليشز','مطعم'],
  ['Burger Point','مطعم'],['الباشا','مطعم'],['ياسمين الشام','مطعم'],['الركن البلدي','مطعم'],['أو كي (حي المطار)','مطعم'],
  ['صيدلية عواض','صيدلية'],['صيدلية ابن زياد','صيدلية'],['صيدلية عبدالرحمن','صيدلية'],
  ['أبو الفاضل بلازا (الكورنيش)','مول'],['أبو الفاضل بلازا (ترانسيت)','مول'],
  ['سوبر ماركت الخيرات','سوبر ماركت'],['ماركت عبد الرحيم','سوبر ماركت'],['هلا ماركت','سوبر ماركت'],
  ['المؤتمن','سوبر ماركت'],['أبو ضراع','سوبر ماركت']
].map(([name, category]) => ({ name, category }));

// قائمة أسعار التوصيل بالرينج من السوق إلى الأحياء، كما أملاها المالك في 2026-12-26
// وأكدها؛ الرينج يظهر للعميل، والسعر النهائي داخل الرينج تختاره الإدارة عند مراجعة الطلب.
// طلب من حي لحي لا رينج جاهز له: الإدارة تحدد سعره.
const PRICE_RANGES = [
  ['الكورنيش',6,8],['ديم مدينة شرق',7,9],['حي العظمة',7,9],['سكة حديد',7,10],
  ['حي الشاطئ',7,10],['ديم سواكن',7,10],['ديم جابر',7,11],['ديم مدينة غرب',8,10],
  ['الأغاريق',8,10],['طردونا',8,11],['كوريا',8,11],['ترانسيت',8,11],
  ['حي المطار مربع 20',8,11],['حي الخليج',8,11],['سلالاب السلام',8,12],
  ['سلالاب تلاتالف',8,12],['سلالاب الريفي',8,12],['حي العاملين',8,12],
  ['سلالاب مربع 1 أو 2 أو 3',8,13],['دبايوا',9,11],['أبو حشيش',9,12],
  ['سلالاب مربع 4 أو 5 أو 6',9,13],['شقر مربع 7 أو 8 أو 9',9,13],['ديم عرب',9,13],
  ['ديم النور مربع 1 أو 2',9,13],['هدل',9,14],['سلبونا',9,14],
  ['ديم النور مربع 3',10,13],['حي المطار جوار الجوية',10,13],
  ['حي المطار جوار القنصلية',10,15],['الثورة',11,16],['الإسكان',12,16],
  ['ديم النور مربع 4 أو 5 أو 6',12,16]
].map(([name, min, max]) => ({ name, min, max }));
const clean = (s, max = 500) => String(s ?? '').trim().slice(0, max);
const money = n => Math.round(Number(n) || 0);

// ---------- عروض آمنة (بدون أرقام سرية/صور مستندات لغير الإدارة) ----------
function pubOrder(o, viewerRole, viewerId) {
  const cust = db.customers.find(c => c.id === o.customerId);
  const cap = o.captainId ? db.captains.find(c => c.id === o.captainId) : null;
  const showPhone = viewerRole === 'admin' || viewerRole === 'customer' ||
    (viewerRole === 'captain' && o.captainId === viewerId);
  // الكابتن قبل القبول يرى فقط من أين إلى أين وسعر التوصيل؛
  // نص طلب العميل وتفاصيل المكان لا تُرسل له إلا بعد قبوله الطلب
  const showItems = viewerRole === 'admin' || viewerRole === 'customer' ||
    (viewerRole === 'captain' && o.captainId === viewerId);
  return {
    id: o.id, status: o.status, fromText: o.fromText, items: showItems ? o.items : null,
    neighborhood: o.neighborhood, square: showItems ? o.square : '',
    locationText: o.neighborhood && !showItems ? '' : o.locationText,
    placeNote: showItems ? (o.placeNote || '') : '', fee: o.fee, quotePrice: o.quotePrice,
    quoteStatus: o.quoteStatus, rejectReason: o.rejectReason || '',
    customerPhone: showPhone && cust ? cust.phone : null,
    // توصيل المالك بنفسه: العميل يرى «فريق وصّلها» فقط (لا اسم المالك)،
    // والإدارة ترى أنه توصيل مالك وباسم من
    captainName: cap ? cap.name : o.ownerDeliver
      ? (viewerRole === 'admin' ? (o.ownerName || 'المالك') : 'فريق وصّلها') : null,
    captainPhone: cap && viewerRole !== 'captain' ? cap.phone : null,
    ownerDeliver: viewerRole === 'admin' ? !!o.ownerDeliver : undefined,
    commission: o.commission || 0, createdAt: o.createdAt, deliveredAt: o.deliveredAt || null
  };
}
const pubCaptain = (c, admin) => ({
  id: c.id, name: c.name, phone: c.phone, plate: c.plate, status: c.status,
  balance: c.balance, createdAt: c.createdAt,
  license: admin ? c.license : undefined
});

// ---------- HTTP ----------
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store'
  });
  res.end(body);
}
const fail = (res, code, error) => send(res, code, { ok: false, error });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 5 * 1024 * 1024) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
const collOf = role => ({ admin: db.admins, customer: db.customers, captain: db.captains })[role];
// بوابة الإدارة: صفحة الإدارة وحدها تعرف المسار السري وترسله مع كل طلب
function adminGateOk(req) {
  const given = String(req.headers['x-wassilha-gate'] || '');
  const expected = ADMIN_PATH.slice(1);
  return given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function api(req, res, url) {
  const p = url.pathname, method = req.method;
  const body = method === 'POST' ? await readBody(req).catch(() => null) : {};
  if (body === null) return fail(res, 400, 'طلب غير صالح');
  const me = auth(req);
  const need = role => me && (role === 'any' || me.role === role);

  // عام
  if (p === '/api/public/info') return send(res, 200, {
    ok: true, open: isOpen(), paused: db.settings.paused,
    openHour: db.settings.openHour, closeHour: db.settings.closeHour,
    neighborhoods: NEIGHBORHOODS, shopSuggestions: SHOP_SUGGESTIONS, priceRanges: PRICE_RANGES, whatsapp: db.settings.whatsapp,
    counters: {
      pendingCaptains: db.captains.filter(c => c.status === 'pending').length,
      customers: db.customers.length,
      pendingReview: db.orders.filter(o => o.status === 'review').length
    }
  });

  // عدّادات عامة للمراقبة فقط: أعداد مجردة دون أي بيانات شخصية أو إعدادات،
  // حتى تصل المالك إشعارات التسجيل الجديد وهو بعيد عن التطبيق
  if (p === '/api/meta') return send(res, 200, {
    ok: true, storage: storageMode,
    counters: {
      captains: db.captains.length,
      pending_captains: db.captains.filter(c => c.status === 'pending').length,
      customers: db.customers.length,
      pending_review: db.orders.filter(o => o.status === 'review').length
    }
  });

  // استيراد بيانات الإنتاج مرة واحدة عند النقل لاستضافة جديدة:
  // يعمل فقط قبل إنشاء أي مدير، وببوابة المسار السري، وبعدها يُقفل نهائيًا
  if (p === '/api/admin/import-db' && method === 'POST') {
    if (!adminGateOk(req)) return fail(res, 404, 'غير موجود');
    if (db.admins.length > 0) return fail(res, 403, 'الاستيراد مقفول، توجد بيانات قائمة');
    const incoming = body && body.db;
    if (!incoming || typeof incoming !== 'object' || !Array.isArray(incoming.admins) || !incoming.admins.length)
      return fail(res, 400, 'بيانات استيراد غير صالحة');
    if (REMOTE && !remoteReady) return fail(res, 503, 'قاعدة البيانات غير جاهزة بعد، جرّب بعد قليل');
    db = normalizeDb(incoming);
    saveDb();
    // الاستيراد لا ينجح إلا بعد وصوله قاعدة البيانات فعلًا
    if (REMOTE && !(await flushRemote())) return fail(res, 503, 'تعذّر حفظ الاستيراد في قاعدة البيانات، جرّب تاني');
    return send(res, 200, { ok: true, counters: {
      captains: db.captains.length, customers: db.customers.length,
      pending_captains: db.captains.filter(c => c.status === 'pending').length,
      pending_review: db.orders.filter(o => o.status === 'review').length
    }});
  }

  // حالة إنشاء المدير الأول — لصفحة الإدارة الخاصة فقط
  if (p === '/api/admin/bootstrap') {
    if (!adminGateOk(req)) return fail(res, 404, 'غير موجود');
    return send(res, 200, { ok: true, adminExists: db.admins.length > 0 });
  }

  // تسجيل
  if (p === '/api/register' && method === 'POST') {
    const role = body.role, phone = normPhone(body.phone), pin = normDigits(body.pin);
    if (!['customer', 'captain', 'admin'].includes(role)) return fail(res, 400, 'نوع حساب غير صالح');
    if (role === 'admin' && !adminGateOk(req)) return fail(res, 404, 'غير موجود');
    if (!validPhone(phone)) return fail(res, 400, 'أدخل رقم هاتف سوداني صحيح من 10 أرقام يبدأ بـ 0');
    const minPin = role === 'admin' ? 6 : 4;
    if (!new RegExp(`^\\d{${minPin},12}$`).test(pin)) return fail(res, 400, `الرقم السري أرقام فقط، ${minPin} على الأقل`);
    const coll = collOf(role);
    if (coll.some(u => u.phone === phone)) return fail(res, 409, 'الرقم ده مسجل قبل كدا، سجّل دخولك');
    let user = { id: nextId(), phone, pinHash: hashPin(pin), createdAt: now(), failed: 0, lockedUntil: 0 };
    if (role === 'admin') {
      // أول مدير ينشئه المالك قبل مشاركة الرابط؛ بعدها لا مدير جديد إلا من مدير قائم
      if (db.admins.length > 0) return fail(res, 403, 'تسجيل الإدارة مقفول، المدير الحالي يضيف مديرًا جديدًا من الإعدادات');
      user.name = clean(body.name, 60) || 'الإدارة';
      user.accessLevel = 'owner'; user.permissions = presetPerms('owner');
    } else if (role === 'captain') {
      if (!db.settings.captainsOpen) return fail(res, 403, 'قبول كباتن جدد مقفول حاليًا');
      const name = clean(body.name, 60), plate = clean(body.plate, 30);
      if (!name) return fail(res, 400, 'اكتب اسمك');
      if (!plate) return fail(res, 400, 'اكتب رقم لوحة الموتر');
      const license = checkImage(body.license);
      if (!license) return fail(res, 400, 'ارفع صورة استيكر الموتر (صورة حقيقية، حتى 3 ميغا)');
      Object.assign(user, { name, plate, license, status: 'pending', balance: 0 });
    }
    coll.push(user);
    // إشعار إدارة عند كل تسجيل جديد مع عدّاده، وتنبيه خاص عند بلوغ أول خمسة
    if (role === 'customer') {
      notifyAdmins('new_customer', `عميل جديد سجّل في وصّلها (العميل رقم ${db.customers.length})`);
      if (db.customers.length === 5)
        notifyAdmins('milestone_customers', '🎉 وصلنا أول خمسة عملاء مسجلين في وصّلها');
    }
    if (role === 'captain') {
      notifyAdmins('new_captain', `كابتن جديد بانتظار الاعتماد: ${user.name} (الكابتن رقم ${db.captains.length})`);
      if (db.captains.length === 5)
        notifyAdmins('milestone_captains', '🎉 وصلنا أول خمسة كباتن مسجلين في وصّلها');
    }
    audit(role === 'admin' ? user.name : role, 'register', phone, role === 'admin' ? user : null);
    const token = makeSession(role, user.id); saveDb();
    return send(res, 200, { ok: true, token, role });
  }

  // دخول مع قفل بعد 8 محاولات
  if (p === '/api/login' && method === 'POST') {
    const role = body.role, phone = normPhone(body.phone), pin = normDigits(body.pin);
    if (!['customer', 'captain', 'admin'].includes(role)) return fail(res, 400, 'نوع حساب غير صالح');
    if (role === 'admin' && !adminGateOk(req)) return fail(res, 404, 'غير موجود');
    const user = collOf(role).find(u => u.phone === phone);
    if (!user) return fail(res, 404, role === 'admin' ? 'بيانات الدخول غير صحيحة' : 'الرقم ده ما مسجل، اعمل حساب جديد');
    if (user.lockedUntil > now()) return fail(res, 429, 'الحساب مقفول مؤقتًا لكثرة المحاولات، جرّب بعد ربع ساعة');
    if (!checkPin(pin, user.pinHash)) {
      user.failed = (user.failed || 0) + 1;
      if (user.failed >= 8) { user.lockedUntil = now() + 15 * 60e3; user.failed = 0; audit(role, 'lockout', phone); }
      saveDb();
      return fail(res, 401, role === 'admin' ? 'بيانات الدخول غير صحيحة' : 'الرقم السري غلط');
    }
    user.failed = 0; user.lockedUntil = 0;
    const token = makeSession(role, user.id);
    if (role === 'admin') audit(user.name || 'الإدارة', 'login', 'بداية دوام', user);
    saveDb();
    return send(res, 200, { ok: true, token, role });
  }

  if (!me) return fail(res, 401, 'سجّل دخولك أولًا');
  // جلسة إدارة لا تعمل إلا من صفحة الإدارة الخاصة
  if (me.role === 'admin' && !adminGateOk(req)) return fail(res, 404, 'غير موجود');
  if (p === '/api/logout' && method === 'POST') {
    if (me.role === 'admin') {
      const sh = db.adminShifts.find(x => x.sessionId === me.session.id && !x.endedAt);
      if (sh) sh.endedAt = now();
      auditAdmin(me, 'logout', 'نهاية دوام');
    }
    db.sessions = db.sessions.filter(s => s.id !== me.session.id); saveDb();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me') {
    const u = me.user;
    return send(res, 200, { ok: true, role: me.role, user: me.role === 'captain' ? pubCaptain(u) :
      me.role === 'admin' ? { ...pubAdmin(u), isOwner: isOwner(u),
        shiftStartedAt: scopeFrom(me) === null ? null : me.session.createdAt }
      : { id: u.id, phone: u.phone, name: u.name || null },
      settings: me.role === 'captain' ? { bankakNumber: db.settings.bankakNumber, bankakName: db.settings.bankakName, minTopup: db.settings.minTopup,
        // رسالة انتظار الكابتن مؤقتة لبداية التطبيق فقط: تختفي تلقائيًا
        // بمجرد دخول أول عميلين أو بدء الطلبات
        launchWaiting: db.customers.length < 2 && db.orders.length === 0 } : undefined });
  }
  if (p === '/api/notifications') {
    const list = db.notifications.filter(n => n.role === me.role &&
      (me.role === 'admin' ? inScope(me, n.at) : n.userId === me.user.id)).slice(-50).reverse();
    return send(res, 200, { ok: true, notifications: list.map(n => ({ ...n, read: n.readBy.includes(me.user.id) })),
      unread: list.filter(n => !n.readBy.includes(me.user.id)).length });
  }
  if (p === '/api/notifications/read' && method === 'POST') {
    for (const n of db.notifications)
      if (n.role === me.role && (me.role === 'admin' ? inScope(me, n.at) : n.userId === me.user.id) && !n.readBy.includes(me.user.id))
        n.readBy.push(me.user.id);
    saveDb(); return send(res, 200, { ok: true });
  }

  // ----- العميل -----
  if (p === '/api/orders' && method === 'POST') {
    if (!need('customer')) return fail(res, 403, 'للعملاء فقط');     
    if (!ORDERS_OPEN) return fail(res, 403, 'التطبيق في مرحلة استقبال التسجيلات فقط، الطلبات لسه ما بدت');
    if (!isOpen()) return fail(res, 403, db.settings.paused ? 'الخدمة متوقفة مؤقتًا' :
      `الخدمة من ${db.settings.openHour} صباحًا إلى ${db.settings.closeHour - 12} ليلًا`);
    const fromText = clean(body.fromText, 200), items = clean(body.items, 1000);
    const neighborhood = clean(body.neighborhood, 80), square = clean(body.square, 40);
    const locationText = clean(body.locationText, 300);
    if (!fromText) return fail(res, 400, 'اكتب من وين نجيب طلبك (اسم المحل أو المكان)');
    if (!items) return fail(res, 400, 'اكتب طلباتك');
    if (!neighborhood && !locationText) return fail(res, 400, 'اختار حي الاستلام أو اكتب محلك براك');
    const o = { id: nextId(), customerId: me.user.id, captainId: null, status: 'review',
      fromText, items, neighborhood, square, locationText, placeNote: '',
      fee: null, quotePrice: null, quoteStatus: null, rejectReason: '',
      ownerDeliver: false, ownerAdminId: null, ownerName: null,
      commission: 0, createdAt: now(), deliveredAt: null };
    db.orders.push(o);
    notifyAdmins('new_order', `طلب جديد من ${fromText} إلى ${neighborhood || locationText}`, o.id);
    saveDb();
    return send(res, 200, { ok: true, order: pubOrder(o, 'customer', me.user.id) });
  }
  if (p === '/api/my/orders') {
    const list = me.role === 'customer' ? db.orders.filter(o => o.customerId === me.user.id)
      : me.role === 'captain' ? db.orders.filter(o => o.captainId === me.user.id) : [];
    return send(res, 200, { ok: true, orders: list.slice().reverse().map(o => pubOrder(o, me.role, me.user.id)) });
  }
  let m;
  if ((m = /^\/api\/orders\/(\d+)\/approve-quote$/.exec(p)) && method === 'POST') {
    const o = db.orders.find(x => x.id === +m[1]);
    if (!o || me.role !== 'customer' || o.customerId !== me.user.id) return fail(res, 404, 'الطلب غير موجود');
    if (o.quoteStatus !== 'pending') return fail(res, 409, 'لا يوجد سعر بانتظار موافقتك');
    o.quoteStatus = body.approve ? 'approved' : 'rejected';
    if (o.captainId) notify('captain', o.captainId, 'quote', body.approve ? 'العميل وافق على السعر، اشتري ووصّل' : 'العميل رفض السعر، تواصل معه', o.id);
    if (o.ownerDeliver) notifyAdmins('quote', body.approve ? `العميل وافق على سعر الطلب رقم ${o.id}، اشتري ووصّله` : `العميل رفض سعر الطلب رقم ${o.id}، تواصل معه`, o.id);
    saveDb(); return send(res, 200, { ok: true, order: pubOrder(o, 'customer', me.user.id) });
  }
  if ((m = /^\/api\/orders\/(\d+)\/cancel$/.exec(p)) && method === 'POST') {
    const o = db.orders.find(x => x.id === +m[1]);
    if (!o || me.role !== 'customer' || o.customerId !== me.user.id) return fail(res, 404, 'الطلب غير موجود');
    if (!['review', 'available', 'accepted'].includes(o.status) || o.quoteStatus === 'approved')
      return fail(res, 409, 'لا يمكن إلغاء الطلب في مرحلته الحالية، تواصل مع الإدارة');
    o.status = 'cancelled'; o.statusAt = now();
    notifyAdmins('cancel', `العميل ألغى الطلب رقم ${o.id}`, o.id);
    if (o.captainId) notify('captain', o.captainId, 'cancel', `العميل ألغى الطلب رقم ${o.id}`, o.id);
    saveDb(); return send(res, 200, { ok: true });
  }

  // ----- الكابتن -----
  if (p === '/api/captain/available') {
    if (!need('captain')) return fail(res, 403, 'للكباتن فقط');
    const c = me.user;
    if (c.status !== 'approved') return send(res, 200, { ok: true, orders: [], blocked: 'pending' });
    if (c.balance <= 0) return send(res, 200, { ok: true, orders: [], blocked: 'balance' });
    const declined = new Set(db.declines.filter(d => d.captainId === c.id).map(d => d.orderId));
    const list = db.orders.filter(o => o.status === 'available' && !declined.has(o.id));
    return send(res, 200, { ok: true, orders: list.map(o => pubOrder(o, 'captain', c.id)) });
  }
  if ((m = /^\/api\/captain\/orders\/(\d+)\/(accept|decline|quote|deliver)$/.exec(p)) && method === 'POST') {
    if (!need('captain')) return fail(res, 403, 'للكباتن فقط');
    const c = me.user, o = db.orders.find(x => x.id === +m[1]), act = m[2];
    if (!o) return fail(res, 404, 'الطلب غير موجود');
    if (act === 'accept') {
      if (c.status !== 'approved') return fail(res, 403, 'حسابك لسه بانتظار اعتماد الإدارة');
      if (c.balance <= 0) return fail(res, 403, 'رصيدك انتهى، اشحن من جديد عشان تقبل طلبات');
      // قفل ذري: الخادم أحادي الخيط، الشرط والتغيير في خطوة واحدة لا تتخللها طلبات أخرى
      if (o.status !== 'available' || o.captainId) return fail(res, 409, 'الطلب أخده كابتن تاني');
      o.status = 'accepted'; o.captainId = c.id; o.acceptedAt = now(); o.statusAt = now();
      notifyAdmins('accepted', `الكابتن ${c.name} قبل الطلب رقم ${o.id}`, o.id);
      saveDb(); return send(res, 200, { ok: true, order: pubOrder(o, 'captain', c.id) });
    }
    if (act === 'decline') {
      if (!db.declines.some(d => d.captainId === c.id && d.orderId === o.id))
        db.declines.push({ captainId: c.id, orderId: o.id, at: now() });
      saveDb(); return send(res, 200, { ok: true });
    }
    if (o.captainId !== c.id) return fail(res, 403, 'الطلب ده ما طلبك');
    if (act === 'quote') {
      const price = money(body.price);
      if (price <= 0) return fail(res, 400, 'اكتب سعر الطلبات من المحل');
      o.quotePrice = price; o.quoteStatus = 'pending';
      notify('customer', o.customerId, 'quote', `الكابتن أرسل سعر طلباتك: ${price} جنيه، وافق أو ارفض من التطبيق`, o.id);
      saveDb(); return send(res, 200, { ok: true, order: pubOrder(o, 'captain', c.id) });
    }
    if (act === 'deliver') {
      if (o.status === 'delivered') return send(res, 200, { ok: true, already: true, balance: c.balance, order: pubOrder(o, 'captain', c.id) });
      if (o.status !== 'accepted') return fail(res, 409, 'الطلب ما في حالة توصيل');
      const commission = Math.round((o.fee || 0) * db.settings.commissionPct / 100);
      o.status = 'delivered'; o.deliveredAt = now(); o.statusAt = now(); o.commission = commission;
      c.balance -= commission;
      db.walletTx.push({ id: nextId(), captainId: c.id, type: 'commission', amount: -commission,
        balanceAfter: c.balance, orderId: o.id, at: now() });
      if (c.balance <= 0) notify('captain', c.id, 'balance', 'رصيدك انتهى، اشحن من جديد عشان تقبل طلبات');
      notifyAdmins('delivered', `تم تسليم الطلب رقم ${o.id}، العمولة ${commission} جنيه`, o.id);
      saveDb();
      return send(res, 200, { ok: true, commission, balance: c.balance, order: pubOrder(o, 'captain', c.id) });
    }
  }
  if (p === '/api/captain/topup' && method === 'POST') {
    if (!need('captain')) return fail(res, 403, 'للكباتن فقط');
    const amount = money(body.amount);
    if (amount < db.settings.minTopup) return fail(res, 400, `الحد الأدنى للشحن ${db.settings.minTopup} جنيه`);
    const receipt = checkImage(body.receipt);
    if (!receipt) return fail(res, 400, 'ارفع صورة إشعار بنكك (صورة حقيقية، حتى 3 ميغا)');
    const t = { id: nextId(), captainId: me.user.id, amount, receipt, status: 'pending', createdAt: now() };
    db.topups.push(t);
    notifyAdmins('topup', `طلب شحن ${amount} جنيه من الكابتن ${me.user.name}`);
    saveDb(); return send(res, 200, { ok: true, topup: { id: t.id, amount, status: t.status } });
  }
  if (p === '/api/captain/wallet') {
    if (!need('captain')) return fail(res, 403, 'للكباتن فقط');
    return send(res, 200, { ok: true, balance: me.user.balance,
      tx: db.walletTx.filter(t => t.captainId === me.user.id).slice().reverse().slice(0, 100),
      topups: db.topups.filter(t => t.captainId === me.user.id).slice().reverse()
        .map(t => ({ id: t.id, amount: t.amount, status: t.status, createdAt: t.createdAt })) });
  }
  if (p === '/api/captain/profile' && method === 'POST') {
    if (!need('captain')) return fail(res, 403, 'للكباتن فقط');
    if (body.name) me.user.name = clean(body.name, 60);
    if (body.plate) me.user.plate = clean(body.plate, 30);
    saveDb(); return send(res, 200, { ok: true, user: pubCaptain(me.user) });
  }
  if (p === '/api/account/delete' && method === 'POST') {
    if (me.role === 'admin') return fail(res, 403, 'حساب الإدارة لا يُحذف من هنا');
    const coll = collOf(me.role), i = coll.findIndex(u => u.id === me.user.id);
    if (i >= 0) coll.splice(i, 1);
    db.sessions = db.sessions.filter(s => !(s.role === me.role && s.userId === me.user.id));
    audit(me.role, 'self-delete', me.user.phone); saveDb();
    return send(res, 200, { ok: true });
  }

  // ----- الإدارة -----
  if (me.role !== 'admin') return fail(res, 403, 'للإدارة فقط');
    
  // فتح صفحة الإدارة بجلسة محفوظة: يُسجَّل في سجل الحركات، بحد أقصى مرة كل 5 دقائق لكل مدير   
  if (p === '/api/admin/open' && method === 'POST') {     
    const last = [...db.audit].reverse().find(a => a.action === 'admin-open' && a.actorId === me.user.id);     
    if (!last || now() - last.at >= 5 * 60 * 1000) { auditAdmin(me, 'admin-open', me.user.phone || ''); saveDb(); }     
    return send(res, 200, { ok: true });   }   
  if (p === '/api/admin/overview') {
    const from = scopeFrom(me);
    const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get('hours')) || 24));
    const since = from !== null ? from : now() - hours * 3600e3;
    const delivered = db.orders.filter(o => o.status === 'delivered' && o.deliveredAt >= since);
    const scoped = (arr, ts) => arr.filter(x => (ts(x) || 0) >= since);
    return send(res, 200, { ok: true, hours: from !== null ? null : hours,
      accessLevel: me.user.accessLevel, isOwner: isOwner(me.user),
      permissions: adminPerms(me.user),
      shiftStartedAt: from, // بداية الدوام للمحدود، null لمن يرى الكل
      profit: delivered.reduce((sum, o) => sum + (o.commission || 0), 0),
      deliveredCount: delivered.length,
      ordersIn: scoped(db.orders, o => o.createdAt).length,
      customers: scoped(db.customers, c => c.createdAt).length,
      captainsApproved: from !== null
        ? scoped(db.captains.filter(c => c.status === 'approved'), c => c.statusAt || c.createdAt).length
        : db.captains.filter(c => c.status === 'approved').length,
      pendingCaptains: scoped(db.captains.filter(c => c.status === 'pending'), c => c.createdAt).length,
      pendingReview: scoped(db.orders.filter(o => o.status === 'review'), o => o.createdAt).length,
      pendingTopups: scoped(db.topups.filter(t => t.status === 'pending'), t => t.createdAt).length,
      // العدّاد العام للمالك ومن له صلاحية الكل فقط
      totalDelivered: from !== null ? null : db.orders.filter(o => o.status === 'delivered').length,
      // عدّاد الإطلاق: أول خمسة كباتن وأول خمسة عملاء (لمن يرى الكل فقط)
      launch: from !== null ? null : {
        captains: db.captains.length, customers: db.customers.length,
        captainsMilestone: db.captains.length >= 5, customersMilestone: db.customers.length >= 5
      },
      settings: canAdmin(me, 'settings') ? db.settings : undefined });
  }
  // ملخص فترة للمالك (ومن مُنح صلاحية الملخص): طلبات وأرباح ودخل وخروج لأي فترة
  if (p === '/api/admin/summary') {
    if (!canAdmin(me, 'summary')) return fail(res, 403, 'ملخص الفترات للمالك فقط');
    let to = Number(url.searchParams.get('to')) || now();
    let from = Number(url.searchParams.get('from')) || (to - (Number(url.searchParams.get('hours')) || 24) * 3600e3);
    if (from > to) [from, to] = [to, from];
    const inP = ts => ts >= from && ts <= to;
    const created = db.orders.filter(o => inP(o.createdAt));
    const delivered = db.orders.filter(o => o.status === 'delivered' && inP(o.deliveredAt || 0));
    const byStatus = {};
    for (const o of created) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    const topApproved = db.topups.filter(t => t.status === 'approved' && inP(t.decidedAt || t.createdAt));
    const topRejected = db.topups.filter(t => t.status === 'rejected' && inP(t.decidedAt || t.createdAt));
    const tx = db.walletTx.filter(t => inP(t.at));
    const commissionProfit = delivered.reduce((sum, o) => sum + (o.commission || 0), 0);
    const topupIn = topApproved.reduce((sum, t) => sum + t.amount, 0);
    const actions = db.audit.filter(a => inP(a.at));
    const byActor = {};
    for (const a of actions) byActor[a.actorName || a.actor] = (byActor[a.actorName || a.actor] || 0) + 1;
    const ownerDelivered = delivered.filter(o => o.ownerDeliver);
    return send(res, 200, { ok: true, from, to,
      orders: { created: created.length, byStatus, delivered: delivered.length,
        feesDelivered: delivered.reduce((sum, o) => sum + (o.fee || 0), 0),
        // توصيل المالك بنفسه: عدد وأسعار توصيله، دون عمولة
        ownerDelivered: ownerDelivered.length,
        ownerFeesDelivered: ownerDelivered.reduce((sum, o) => sum + (o.fee || 0), 0) },
      money: { commissionProfit, topupIn, topupApprovedCount: topApproved.length,
        topupRejected: topRejected.reduce((sum, t) => sum + t.amount, 0),
        walletCredits: tx.filter(t => t.amount > 0).reduce((sum, t) => sum + t.amount, 0),
        walletCommissionDebits: -tx.filter(t => t.amount < 0).reduce((sum, t) => sum + t.amount, 0),
        cashIn: commissionProfit + topupIn },
      people: { customersNew: db.customers.filter(c => inP(c.createdAt)).length,
        captainsNew: db.captains.filter(c => inP(c.createdAt)).length,
        captainsApproved: db.captains.filter(c => c.status === 'approved' && inP(c.statusAt || 0)).length },
      shifts: db.adminShifts.filter(sh => sh.startedAt <= to && (sh.endedAt || now()) >= from)
        .map(sh => ({ adminName: sh.adminName, startedAt: sh.startedAt, endedAt: sh.endedAt })),
      actionsByAdmin: byActor,
      actions: actions.slice(-50).reverse() });
  }
  if (p === '/api/admin/orders') {
    const status = url.searchParams.get('status');
    const list = db.orders.filter(o => (!status || o.status === status) && inScope(me, o.createdAt)).slice().reverse().slice(0, 200);
    return send(res, 200, { ok: true, orders: list.map(o => pubOrder(o, 'admin')) });
  }
  if ((m = /^\/api\/admin\/orders\/(\d+)\/(approve|reject|take|quote|deliver)$/.exec(p)) && method === 'POST') {
    const o = db.orders.find(x => x.id === +m[1]);
    if (!o || !inScope(me, o.createdAt)) return fail(res, 404, 'الطلب غير موجود');
    if (m[2] === 'approve') {
      const fee = money(body.fee);
      if (fee <= 0) return fail(res, 400, 'حدد سعر التوصيل قبل الاعتماد');
      if (o.status !== 'review') return fail(res, 409, 'الطلب ما بانتظار المراجعة');
      o.fee = fee; o.placeNote = clean(body.placeNote, 300); o.status = 'available'; o.statusAt = now();
      for (const c of db.captains.filter(c => c.status === 'approved' && c.balance > 0))
        notify('captain', c.id, 'new_order', `كابتن، يوجد طلب جديد: من ${o.fromText} إلى ${o.neighborhood || o.locationText}، سعر التوصيل ${fee} جنيه`, o.id);
      auditAdmin(me, 'approve-order', `#${o.id} fee=${fee}`);
    } else if (m[2] === 'reject') {
      if (o.status !== 'review') return fail(res, 409, 'الطلب ما بانتظار المراجعة');
      o.status = 'rejected'; o.statusAt = now(); o.rejectReason = clean(body.reason, 300) || 'نعتذر، لا نستطيع تنفيذ الطلب حاليًا';
      notify('customer', o.customerId, 'rejected', `نعتذر، طلبك اترفض: ${o.rejectReason}`, o.id);
      auditAdmin(me, 'reject-order', `#${o.id}`);
    } else {
      // توصيل المالك بنفسه بموتره في بدايات المشروع: المالك وحده يأخذ الطلب
      // ويتممه من الإدارة، دون عمولة من محفظة أحد
      if (!isOwner(me.user)) return fail(res, 403, 'توصيل الطلب بنفسك للمالك فقط');
      if (m[2] === 'take') {
        // من المراجعة (بسعر يحدده المالك كالمعتاد) أو من الطلبات النازلة للكباتن
        // إن لم يوجد كابتن فاضٍ؛ القفل ذري كقبول الكابتن: يختفي من الكباتن فورًا
        if (!['review', 'available'].includes(o.status) || o.captainId || o.ownerDeliver)
          return fail(res, 409, 'الطلب ما متاح للأخذ حاليًا');
        if (o.status === 'review') {
          const fee = money(body.fee);
          if (fee <= 0) return fail(res, 400, 'حدد سعر التوصيل قبل أخذ الطلب');
          o.fee = fee; o.placeNote = clean(body.placeNote, 300);
        }
        o.status = 'accepted'; o.ownerDeliver = true;
        o.ownerAdminId = me.user.id; o.ownerName = me.user.name || 'المالك';
        o.acceptedAt = now(); o.statusAt = now();
        notify('customer', o.customerId, 'accepted', 'طلبك اتقبل وهو في الطريق إليك', o.id);
        auditAdmin(me, 'owner-take-order', `#${o.id} fee=${o.fee} توصيل المالك`);
      } else {
        if (!o.ownerDeliver || o.ownerAdminId !== me.user.id)
          return fail(res, 403, 'الطلب ده ما أخدته بنفسك');
        if (m[2] === 'quote') {
          // لا شراء قبل موافقة العميل على السعر داخل التطبيق، كقاعدة الكباتن
          if (o.status !== 'accepted') return fail(res, 409, 'الطلب ما في حالة توصيل');
          const price = money(body.price);
          if (price <= 0) return fail(res, 400, 'اكتب سعر الطلبات من المحل');
          o.quotePrice = price; o.quoteStatus = 'pending';
          notify('customer', o.customerId, 'quote', `أرسلنا ليك سعر طلباتك: ${price} جنيه، وافق أو ارفض من التطبيق`, o.id);
          auditAdmin(me, 'owner-quote-order', `#${o.id} price=${price}`);
        } else { // deliver
          if (o.status === 'delivered') return send(res, 200, { ok: true, already: true, order: pubOrder(o, 'admin') });
          if (o.status !== 'accepted') return fail(res, 409, 'الطلب ما في حالة توصيل');
          o.status = 'delivered'; o.deliveredAt = now(); o.statusAt = now(); o.commission = 0;
          notify('customer', o.customerId, 'delivered', 'تم تسليم طلبك، بالعافية', o.id);
          auditAdmin(me, 'owner-deliver-order', `#${o.id} fee=${o.fee} توصيل المالك دون عمولة`);
        }
      }
    }
    saveDb(); return send(res, 200, { ok: true, order: pubOrder(o, 'admin') });
  }
  if (p === '/api/admin/customers')
    return send(res, 200, { ok: true, customers: db.customers.filter(c => inScope(me, c.createdAt)).slice().reverse().map(c => ({ id: c.id, phone: c.phone, createdAt: c.createdAt, orders: db.orders.filter(o => o.customerId === c.id).length })) });
  if (p === '/api/admin/captains')
    return send(res, 200, { ok: true, captains: db.captains.filter(c => inScope(me, c.createdAt)).slice().reverse().map(c => pubCaptain(c, true)) });
  if ((m = /^\/api\/admin\/captains\/(\d+)\/(approve|reject)$/.exec(p)) && method === 'POST') {
    const c = db.captains.find(x => x.id === +m[1]);
    if (!c || !inScope(me, c.createdAt)) return fail(res, 404, 'الكابتن غير موجود');
    c.status = m[2] === 'approve' ? 'approved' : 'rejected'; c.statusAt = now();
    notify('captain', c.id, 'status', m[2] === 'approve' ? 'تم اعتماد حسابك، اشحن رصيدك وابدأ استقبال الطلبات' : 'نعتذر، لم يتم اعتماد حسابك');
    auditAdmin(me, m[2] + '-captain', c.phone); saveDb();
    return send(res, 200, { ok: true, captain: pubCaptain(c, true) });
  }
  if (p === '/api/admin/topups')
    return send(res, 200, { ok: true, topups: db.topups.filter(t => inScope(me, t.createdAt)).slice().reverse().slice(0, 100).map(t => ({
      ...t, captainName: (db.captains.find(c => c.id === t.captainId) || {}).name || '',
      captainPhone: (db.captains.find(c => c.id === t.captainId) || {}).phone || '' })) });
  if ((m = /^\/api\/admin\/captains\/(\d+)\/balance$/.exec(p)) && method === 'POST') {
    const c = db.captains.find(x => x.id === +m[1]);
    if (!c) return fail(res, 404, 'الكابتن غير موجود');
    const delta = Math.round(Number(body.delta) || 0);
    if (!delta) return fail(res, 400, 'أدخل مبلغ التعديل');
    c.balance = Math.max(0, c.balance + delta);
    db.walletTx.push({ id: nextId(), captainId: c.id, type: 'adjust', amount: delta, balanceAfter: c.balance, at: now() });
    notify('captain', c.id, 'topup', `تم تعديل رصيدك، رصيدك الحالي ${c.balance} جنيه`);
    auditAdmin(me, 'adjust-balance', `${c.phone} ${delta} -> ${c.balance}`); saveDb();
    return send(res, 200, { ok: true, balance: c.balance });
  }
  if ((m = /^\/api\/admin\/topups\/(\d+)\/(approve|reject)$/.exec(p)) && method === 'POST') {
    const t = db.topups.find(x => x.id === +m[1]);
    if (!t || !inScope(me, t.createdAt)) return fail(res, 404, 'طلب الشحن غير موجود');
    if (t.status !== 'pending') return fail(res, 409, 'طلب الشحن اتعالج قبل كدا');
    const c = db.captains.find(x => x.id === t.captainId);
    t.status = m[2] === 'approve' ? 'approved' : 'rejected'; t.decidedAt = now();
    if (m[2] === 'approve' && c) {
      c.balance += t.amount;
      db.walletTx.push({ id: nextId(), captainId: c.id, type: 'topup', amount: t.amount, balanceAfter: c.balance, at: now() });
      notify('captain', c.id, 'topup', `تم شحن رصيدك ${t.amount} جنيه، رصيدك الحالي ${c.balance} جنيه`);
    } else if (c) notify('captain', c.id, 'topup', 'طلب الشحن اترفض، راجع الإدارة');
    auditAdmin(me, m[2] + '-topup', `#${t.id} ${t.amount}`); saveDb();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/admin/settings' && method === 'POST') {
    if (!canAdmin(me, 'settings')) return fail(res, 403, 'الإعدادات للمالك فقط');
    const s = db.settings;
    if (body.commissionPct !== undefined) s.commissionPct = Math.min(90, Math.max(0, Number(body.commissionPct) || 0));
    if (body.minTopup !== undefined) s.minTopup = Math.max(0, money(body.minTopup));
    if (body.advanceCap !== undefined) s.advanceCap = Math.max(0, money(body.advanceCap));
    if (body.paused !== undefined) s.paused = !!body.paused;
    if (body.captainsOpen !== undefined) s.captainsOpen = !!body.captainsOpen;
    if (body.bankakNumber !== undefined) s.bankakNumber = clean(body.bankakNumber, 40);
    if (body.bankakName !== undefined) s.bankakName = clean(body.bankakName, 80);
    if (body.openHour !== undefined) s.openHour = Math.min(23, Math.max(0, money(body.openHour)));
    if (body.closeHour !== undefined) s.closeHour = Math.min(24, Math.max(1, money(body.closeHour)));
    auditAdmin(me, 'settings', JSON.stringify(body).slice(0, 200)); saveDb();
    return send(res, 200, { ok: true, settings: s });
  }
  if (p === '/api/admin/admins' && method === 'POST') {
    if (!canAdmin(me, 'manageAdmins')) return fail(res, 403, 'إضافة المديرين للمالك فقط');
    const phone = normPhone(body.phone), pin = normDigits(body.pin);
    if (!validPhone(phone)) return fail(res, 400, 'رقم هاتف غير صحيح');
    if (!/^\d{6,12}$/.test(pin)) return fail(res, 400, 'رقم المدير السري 6 أرقام على الأقل');
    if (db.admins.some(a => a.phone === phone)) return fail(res, 409, 'الرقم مسجل كمدير قبل كدا');
    const level = ['shift', 'full'].includes(body.accessLevel) ? body.accessLevel : 'shift';
    const na = { id: nextId(), phone, pinHash: hashPin(pin), name: clean(body.name, 60) || 'مدير',
      accessLevel: level, permissions: presetPerms(level), createdAt: now(), failed: 0, lockedUntil: 0 };
    db.admins.push(na);
    auditAdmin(me, 'add-admin', `${na.name} ${phone} (${level})`); saveDb();
    return send(res, 200, { ok: true, admins: db.admins.map(pubAdmin) });
  }
  // ترقية/تخفيض صلاحيات مدير: مستوى جاهز أو خيارات فردية — المالك لا يُعدَّل ولا يعدّل أحدٌ نفسه
  if ((m = /^\/api\/admin\/admins\/(\d+)\/access$/.exec(p)) && method === 'POST') {
    if (!canAdmin(me, 'manageAdmins')) return fail(res, 403, 'صلاحيات المديرين للمالك فقط');
    const target = db.admins.find(a => a.id === +m[1]);
    if (!target) return fail(res, 404, 'المدير غير موجود');
    if (isOwner(target)) return fail(res, 403, 'صلاحيات المالك ثابتة');
    if (target.id === me.user.id) return fail(res, 403, 'لا تعدّل صلاحيات نفسك');
    if (['shift', 'full'].includes(body.accessLevel)) {
      target.accessLevel = body.accessLevel;
      target.permissions = presetPerms(body.accessLevel);
    } else if (body.permissions && typeof body.permissions === 'object') {
      const cur = adminPerms(target), next = { ...cur };
      if (['shift', 'all'].includes(body.permissions.dataScope)) next.dataScope = body.permissions.dataScope;
      for (const k of ['settings', 'summary', 'manageAdmins', 'accountTools', 'audit'])
        if (body.permissions[k] !== undefined) next[k] = !!body.permissions[k];
      target.permissions = next; target.accessLevel = 'custom';
    } else return fail(res, 400, 'اختر مستوى صلاحيات أو خيارات فردية');
    auditAdmin(me, 'admin-access', `${target.name}: ${target.accessLevel} ${JSON.stringify(target.permissions)}`);
    saveDb();
    return send(res, 200, { ok: true, admins: db.admins.map(pubAdmin) });
  }
  if (p === '/api/admin/admins')
    return send(res, 200, { ok: true, admins: canAdmin(me, 'manageAdmins')
      ? db.admins.map(pubAdmin) : [pubAdmin(me.user)] });
  if (p === '/api/admin/reset-pin' && method === 'POST') {
    if (!canAdmin(me, 'accountTools')) return fail(res, 403, 'أدوات الحسابات للمالك فقط');
    const role = body.role, phone = normPhone(body.phone), pin = normDigits(body.pin);
    if (!['customer', 'captain'].includes(role)) return fail(res, 400, 'نوع حساب غير صالح');
    if (!/^\d{4,12}$/.test(pin)) return fail(res, 400, 'الرقم السري 4 أرقام على الأقل');
    const u = collOf(role).find(x => x.phone === phone);
    if (!u) return fail(res, 404, 'الحساب غير موجود');
    u.pinHash = hashPin(pin); u.failed = 0; u.lockedUntil = 0;
    db.sessions = db.sessions.filter(s => !(s.role === role && s.userId === u.id));
    auditAdmin(me, 'reset-pin', role + ' ' + phone); saveDb();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/admin/delete-account' && method === 'POST') {
    if (!canAdmin(me, 'accountTools')) return fail(res, 403, 'أدوات الحسابات للمالك فقط');
    const role = body.role, phone = normPhone(body.phone);
    if (!['customer', 'captain'].includes(role)) return fail(res, 400, 'نوع حساب غير صالح');
    const coll = collOf(role), i = coll.findIndex(x => x.phone === phone);
    if (i < 0) return fail(res, 404, 'الحساب غير موجود');
    const [u] = coll.splice(i, 1);
    db.sessions = db.sessions.filter(s => !(s.role === role && s.userId === u.id));
    auditAdmin(me, 'delete-account', role + ' ' + phone); saveDb();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/admin/audit')
    return send(res, 200, { ok: true, audit: (canAdmin(me, 'audit')
      ? (isOwner(me.user) ? db.audit : db.audit.filter(a => a.action !== 'admin-open')) // حركات «فتح الإدارة» للمالك فقط       
                                              : db.audit.filter(a => a.actorId === me.user.id && a.action !== 'admin-open')).slice(-100).reverse(),
      shifts: canAdmin(me, 'audit') ? db.adminShifts.slice(-50).reverse() : undefined });
  return fail(res, 404, 'غير موجود');
}

// ---------- ملفات ثابتة ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    // صفحة الإدارة الخاصة: المسار السري وحده، ولا تظهر في أي مكان عام.
    // تبقى على رابطها دائمًا: عند انتهاء الجلسة تعرض دخول الإدارة فقط،
    // ولا تتحول أبدًا لصفحة العميل/الكابتن
    if (url.pathname === ADMIN_PATH) {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
      const html = fs.readFileSync(path.join(PRIVATE_DIR, 'admin.html'), 'utf8')
        .replace('__ADMIN_MANIFEST__', ADMIN_PATH + '/manifest.webmanifest');
      return res.end(html);
    }
    // مانيفست تثبيت خاص بالإدارة تحت المسار السري نفسه، حتى تُثبَّت أيقونة
    // إدارة مستقلة على هاتف المالك تفتح صفحة الإدارة لا واجهة العملاء
    if (url.pathname === ADMIN_PATH + '/manifest.webmanifest') {
      res.writeHead(200, { 'Content-Type': MIME['.webmanifest'], 'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({
        name: 'وصّلها — الإدارة', short_name: 'إدارة وصّلها',
        start_url: ADMIN_PATH, scope: ADMIN_PATH, id: ADMIN_PATH,
        display: 'standalone', dir: 'rtl', lang: 'ar',
        background_color: '#0a1512', theme_color: '#0b3d2e',
        icons: [
          { src: '/icon-v2-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-v2-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
      }));
    }
    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.normalize(path.join(PUBLIC_DIR, file));
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      // لا صفحة بديلة للمسارات المجهولة: 404 صريح حتى لا يُكشف شيء بالتخمين
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end('غير موجود');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': file.endsWith('.html') || file.endsWith('sw.js') || file.endsWith('.webmanifest') ? 'no-cache' : 'public, max-age=86400' });
    res.end(fs.readFileSync(full));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 500, 'حدث خطأ، جرّب تاني');
  }
});
let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return; shuttingDown = true;
  console.log('shutdown ' + sig + ', flushing…');
  try { await Promise.race([flushRemote(), new Promise(r => setTimeout(r, 5000))]); } catch {}
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
initDb()
  .catch(e => { console.error('initDb failed, file mode:', e); storageMode = 'file-fallback'; })
  .finally(() => server.listen(PORT, () => console.log('wassilha listening on ' + PORT + ' storage=' + storageMode)));
