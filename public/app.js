'use strict';
const $ = s => document.querySelector(s);
const app = $('#app');
let META = null, ROLE = localStorage.getItem('ws_role') || '';
const ROLE_PARAM = new URLSearchParams(location.search).get('role');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => Number(n || 0).toLocaleString('en-US');
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'حدث خطأ');
  return d;
}
const STATUS = { pending_review:'قيد مراجعة الإدارة', rejected_admin:'مرفوض من الإدارة', open:'بانتظار كابتن',
  accepted:'الكابتن في الطريق للمحل', price_pending:'بانتظار موافقتك على السعر', price_approved:'وافقت على السعر',
  purchased:'تم الشراء، في الطريق إليك', delivered:'تم التسليم', cancelled:'ملغي', dispute:'نزاع عند الإدارة' };
const waLink = () => `https://wa.me/249${META.whatsapp.replace(/^0/,'')}`;
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e;
  document.querySelectorAll('.install-now').forEach(b => b.style.display = 'block'); });
async function installNow() { if (!deferredInstall) return; deferredInstall.prompt();
  await deferredInstall.userChoice; deferredInstall = null; }
function installCard() {
  return `<div class="card"><button class="gold install-now" style="display:${deferredInstall?'block':'none'};width:100%;font-size:18px" onclick="installNow()">📲 ثبّت تطبيق وصّلها على هاتفك</button>
  <details><summary>كيف تنزّل التطبيق على هاتفك؟</summary>
  <h3>أندرويد (Chrome)</h3><p class="muted">افتح رابط التطبيق، اضغط ⋮ أعلى المتصفح، اختر «إضافة إلى الشاشة الرئيسية» أو «تثبيت التطبيق»، ثم «تثبيت». تظهر أيقونة وصّلها كأي تطبيق.</p>
  <h3>آيفون (Safari)</h3><p class="muted">افتح الرابط في Safari، اضغط زر المشاركة ⤴، اختر «إضافة إلى الشاشة الرئيسية»، ثم «إضافة».</p>
  </details></div>`;
}
function hoursCard() {
  return `<div class="card"><span class="badge ${META.open?'ok':'bad'}">${META.open?'مفتوح الآن':'مغلق الآن'}</span>
  <span class="muted">مواعيد العمل: ${META.work_start} صباحًا – ${META.work_end} ليلًا بتوقيت الخرطوم</span>
  <a class="wa" href="${waLink()}" target="_blank" rel="noopener">واتساب وصّلها: ${META.whatsapp} (واتساب فقط، لا مكالمات)</a></div>`;
}
async function updatesHtml() {
  try { const u = await api('GET', '/api/updates'); if (!u.length) return '';
    return `<div class="card"><h2>تحديثات التطبيق</h2>${u.map(x =>
      `<div class="order"><b>${esc(x.title)}</b><p class="muted">${esc(x.body)}</p><span class="muted">${esc((x.created_at||'').slice(0,10))}</span></div>`).join('')}</div>`;
  } catch { return ''; }
}
function feedbackCard() {
  return `<div class="card"><h2>رأيك يهمنا</h2>
  <div class="stars" id="stars">${[1,2,3,4,5].map(i=>`<button data-v="${i}">★</button>`).join('')}</div>
  <label>النوع</label><select id="fb_type"><option>رأي</option><option>مشكلة</option><option>اقتراح تطوير</option></select>
  <label>رسالتك</label><textarea id="fb_text" rows="3"></textarea>
  <button class="gold" onclick="sendFeedback()">إرسال</button><div id="fb_msg"></div>
  <div id="fb_mine"></div></div>`;
}
let fbRating = 0;
async function sendFeedback() {
  try { await api('POST', '/api/feedback', { rating: fbRating, type: $('#fb_type').value, text: $('#fb_text').value });
    $('#fb_msg').innerHTML = '<p class="good">وصلتنا رسالتك، شكرًا</p>'; loadMyFeedback();
  } catch (e) { $('#fb_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function loadMyFeedback() {
  const el = $('#fb_mine'); if (!el) return;
  try { const rows = await api('GET', '/api/feedback/mine');
    el.innerHTML = rows.map(r => `<div class="order"><span class="badge">${esc(r.type)}</span>
      <span class="badge">${esc(r.status)}</span><p>${esc(r.text)}</p>
      ${r.admin_reply ? `<p class="good">رد الإدارة: ${esc(r.admin_reply)}</p>` : ''}</div>`).join('');
    document.querySelectorAll('#stars button').forEach(b => b.onclick = () => {
      fbRating = Number(b.dataset.v);
      document.querySelectorAll('#stars button').forEach(x => x.classList.toggle('on', Number(x.dataset.v) <= fbRating));
    });
  } catch {}
}
function logoutBtn() { return `<button class="ghost" onclick="logout()">تسجيل الخروج</button>`; }
async function logout() { await api('POST', '/api/logout'); ROLE=''; localStorage.removeItem('ws_role'); render(); }

// ---------- Home / auth ----------
function home() {
  app.innerHTML = `${hoursCard()}
  <div class="tabs">
    <button id="tab_c" class="on" onclick="authTab('customer')">عميل</button>
    <button id="tab_k" onclick="authTab('captain')">كابتن</button>
  </div><div id="auth"></div>${installCard()}<div id="upd"></div>`;
  authTab((location.hash === '#captain' || ROLE_PARAM === 'captain') ? 'captain' : 'customer'); updatesHtml().then(h => $('#upd').innerHTML = h);
}
function authTab(role) {
  $('#tab_c').classList.toggle('on', role === 'customer');
  $('#tab_k').classList.toggle('on', role === 'captain');
  if (role === 'customer') {
  $('#auth').innerHTML = `<div class="card"><h2>دخول العميل</h2>
    <p class="muted">برقم هاتفك فقط ورمز سري تختاره.</p>
    <label>رقم الهاتف</label><input id="phone" inputmode="tel" placeholder="09xxxxxxxx">
    <label>الرمز السري (PIN)</label><input id="pin" inputmode="numeric" type="password">
    <button onclick="custAuth('login')">تسجيل الدخول</button>
    <button class="gold" onclick="custAuth('register')">حساب جديد</button><div id="msg"></div></div>`;
  } else {
    $('#auth').innerHTML = `<div class="card"><h2>دخول الكابتن</h2>
    <label>رقم الهاتف</label><input id="phone" inputmode="tel" placeholder="09xxxxxxxx">
    <label>الرمز السري (PIN)</label><input id="pin" inputmode="numeric" type="password">
    <button onclick="capLogin()">تسجيل الدخول</button><div id="msg"></div></div>
    <div class="card"><h2>انضم ككابتن</h2>
    <p><b>شروط الانضمام:</b> صورة إثبات شخصية، وصورة رخصة موتر، وصورة استيكر ساري — الثلاثة إلزامية، ويراجعها المدير قبل اعتمادك.</p>
    ${META.captains_open ? '' : '<p class="err">قبول كباتن جدد مقفول حاليًا</p>'}
    <label>الاسم الكامل</label><input id="c_name">
    <label>رقم الهاتف</label><input id="c_phone" inputmode="tel">
    <label>الرمز السري (PIN)</label><input id="c_pin" inputmode="numeric" type="password">
    <label>رقم لوحة الموتر</label><input id="c_plate">
    <label>صورة إثبات الشخصية</label><input id="c_doc_id" type="file" accept="image/*">
    <label>صورة رخصة الموتر</label><input id="c_doc_lic" type="file" accept="image/*">
    <label>صورة الاستيكر</label><input id="c_doc_stk" type="file" accept="image/*">
    <button class="gold" onclick="capApply()">إرسال طلب الانضمام</button><div id="c_msg"></div></div>`;
  }
}
async function custAuth(kind) {
  try { await api('POST', '/api/customer/' + kind, { phone: $('#phone').value, pin: $('#pin').value });
    ROLE = 'customer'; localStorage.setItem('ws_role', ROLE); render();
  } catch (e) { $('#msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function capLogin() {
  try { await api('POST', '/api/captain/login', { phone: $('#phone').value, pin: $('#pin').value });
    ROLE = 'captain'; localStorage.setItem('ws_role', ROLE); render();
  } catch (e) { $('#msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function fileB64(input) { return new Promise((resolve, reject) => {
  const f = input.files[0]; if (!f) return resolve(null);
  const img = new Image(); const url = URL.createObjectURL(f);
  img.onload = () => { const max = 1200, sc = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement('canvas'); cv.width = img.width * sc; cv.height = img.height * sc;
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    URL.revokeObjectURL(url); resolve(cv.toDataURL('image/jpeg', 0.82)); };
  img.onerror = reject; img.src = url;
}); }
async function capApply() {
  try {
    const body = { name: $('#c_name').value, phone: $('#c_phone').value, pin: $('#c_pin').value, plate: $('#c_plate').value,
      doc_id: await fileB64($('#c_doc_id')), doc_licence: await fileB64($('#c_doc_lic')), doc_sticker: await fileB64($('#c_doc_stk')) };
    const r = await api('POST', '/api/captain/apply', body);
    ROLE = 'captain'; localStorage.setItem('ws_role', ROLE); alert(r.note); render();
  } catch (e) { $('#c_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------- Customer ----------
async function customerHome() {
  const zones = META.zones.map(z => `<option>${esc(z.name)}</option>`).join('');
  const shops = META.shops.map(s => `<option value="${esc(s.name)}">${esc(s.name)} — ${esc(s.category)}</option>`).join('');
  app.innerHTML = `${hoursCard()}
  <div class="card"><h2>اطلب الآن</h2>
    <label>من أين؟</label><select id="o_shop">${shops}<option value="__free">مكان آخر (اكتبه بنفسك)</option></select>
    <div id="free_wrap" class="hidden"><label>اسم المكان</label><input id="o_free">
    <label>حي المكان</label><select id="o_origin">${zones}</select></div>
    <label>ماذا تريد؟</label><textarea id="o_items" rows="2" placeholder="مثال: شاورما دجاج ×2 وعصير"></textarea>
    <label>حي التوصيل</label><select id="o_dest">${zones}</select>
    <label>وصف مكانك (علامة قريبة)</label><input id="o_addr">
    <button class="ghost" onclick="getLoc()">📍 أرفق موقعي الحالي</button><span id="loc_msg" class="muted"></span>
    <button class="gold" onclick="placeOrder()" ${META.open ? '' : 'disabled'}>${META.open ? 'إرسال الطلب' : 'خارج مواعيد العمل'}</button>
    <div id="o_msg"></div>
    <p class="muted">يمر طلبك على الإدارة أولًا لتأكيد سعر التوصيل، ثم يصل الكباتن. لا شراء قبل موافقتك على سعر الطلب من المحل. الدفع عند الاستلام (طلب + توصيل).</p>
  </div>
  <div class="card"><h2>طلباتي</h2><div id="my_orders">…</div></div>
  ${feedbackCard()}${installCard()}<div id="upd"></div>${logoutBtn()}`;
  $('#o_shop').onchange = e => $('#free_wrap').classList.toggle('hidden', e.target.value !== '__free');
  updatesHtml().then(h => $('#upd').innerHTML = h); loadMyFeedback(); loadCustomerOrders();
}
let custLoc = null;
function getLoc() { navigator.geolocation?.getCurrentPosition(
  p => { custLoc = { lat: p.coords.latitude, lng: p.coords.longitude }; $('#loc_msg').textContent = 'تم إرفاق الموقع ✓'; },
  () => $('#loc_msg').textContent = 'تعذر تحديد الموقع، اكتب وصفًا واضحًا'); }
async function placeOrder() {
  const free = $('#o_shop').value === '__free';
  try {
    const r = await api('POST', '/api/orders', {
      shop_name: free ? $('#o_free').value : $('#o_shop').value,
      origin_zone: free ? $('#o_origin').value : 'السوق الكبير',
      dest_zone: $('#o_dest').value, items_text: $('#o_items').value, address_desc: $('#o_addr').value,
      lat: custLoc?.lat, lng: custLoc?.lng });
    $('#o_msg').innerHTML = `<p class="good">وصل طلبك #${r.id} — ${r.status}</p>`; loadCustomerOrders();
  } catch (e) { $('#o_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function loadCustomerOrders() {
  const el = $('#my_orders'); if (!el) return;
  try { const rows = await api('GET', '/api/customer/orders');
    el.innerHTML = rows.length ? rows.map(o => `<div class="order">
      <b>#${o.id} — ${esc(o.shop_name)}</b> <span class="badge gold">${esc(STATUS[o.status] || o.status)}</span>
      <p class="muted">${esc(o.items_text)}<br>إلى: ${esc(o.dest_zone)} ${o.address_desc ? '— ' + esc(o.address_desc) : ''}</p>
      ${o.status === 'pending_review' ? '<p class="muted">سعر التوصيل يُؤكَّد بعد مراجعة الإدارة</p>' :
        `<p>سعر التوصيل: <b>${money(o.delivery_fee)}</b></p>`}
      ${o.reject_reason ? `<p class="err">${esc(o.reject_reason)}</p>` : ''}
      ${o.captain_phone ? `<p class="muted">الكابتن: ${esc(o.captain_phone)} — لوحة ${esc(o.captain_plate || '')}</p>` : ''}
      ${o.status === 'price_pending' ? `<p class="big">سعر طلبك من المحل: ${money(o.item_price)}</p>
        <p>الإجمالي عند الاستلام: <b>${money(o.item_price + o.delivery_fee)}</b></p>
        <div class="row"><button class="gold" onclick="custAct(${o.id},'approve-price')">موافق، اشترِ</button>
        <button class="bad" onclick="custAct(${o.id},'reject-price')">غير موافق</button></div>` : ''}
      ${!['delivered','cancelled','rejected_admin'].includes(o.status) ?
        `<button class="ghost small" onclick="custAct(${o.id},'cancel')">إلغاء الطلب</button>` : ''}
    </div>`).join('') : '<p class="muted">لا طلبات بعد</p>';
  } catch (e) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function custAct(id, act) {
  try { const r = await api('POST', `/api/customer/orders/${id}/${act}`, {});
    if (r.note) alert(r.note); loadCustomerOrders();
  } catch (e) { alert(e.message); }
}

// ---------- Captain ----------
async function captainHome() {
  let me;
  try { me = await api('GET', '/api/captain/me'); } catch { ROLE=''; return render(); }
  if (me.status !== 'approved') {
    app.innerHTML = `${hoursCard()}<div class="card"><h2>حالة حسابك</h2>
      <p>${me.status === 'pending' ? 'طلب انضمامك قيد مراجعة الإدارة. نتواصل معك واتساب عند الاعتماد.' :
        'لم يُعتمد طلبك. ' + esc(me.reject_reason || '')}</p></div>${logoutBtn()}`;
    return;
  }
  app.innerHTML = `${hoursCard()}
  <div class="card"><h2>محفظتي</h2><p class="big">${money(me.wallet)} جنيه</p>
    <p class="muted">عمولة التطبيق ${me.commission_pct}% من سعر التوصيل تُخصم عند «تم تسليم الطلب». إذا انتهى رصيدك لا تقبل طلبات حتى تشحن.</p>
    <h3>شحن المحفظة ببنكك</h3>
    <p>حوّل إلى حساب <b>${esc(me.bank_account)}</b> باسم <b>${esc(me.bank_name)}</b>
    <button class="small ghost" onclick="navigator.clipboard?.writeText('${esc(me.bank_account)}')">نسخ الرقم</button></p>
    <label>المبلغ المحوَّل (الحد الأدنى ${money(me.min_topup)})</label><input id="t_amount" inputmode="numeric">
    <label>صورة إشعار التحويل</label><input id="t_img" type="file" accept="image/*">
    <button class="gold" onclick="topup()">إرسال صورة الإشعار للإدارة</button><div id="t_msg"></div>
    ${me.topups.map(t => `<div class="order">شحن ${money(t.amount)} — <span class="badge">${esc(t.status)}</span>
      ${t.reject_reason ? `<span class="err">${esc(t.reject_reason)}</span>` : ''}</div>`).join('')}
    <h3>آخر الحركات</h3>${me.tx.map(t => `<p class="muted">${esc(t.note || t.type)}: ${money(t.amount)}</p>`).join('') || '<p class="muted">لا حركات بعد</p>'}
  </div>
  <div class="card"><h2>طلبات جديدة</h2><p class="muted">يظهر «من أين» فقط، والتفاصيل بعد القبول. أول من يقبل يأخذ الطلب.</p>
    <div id="open_orders">…</div><button class="ghost" onclick="loadOpen()">تحديث</button></div>
  <div class="card"><h2>مشاويري</h2><div id="my_trips">…</div></div>
  ${feedbackCard()}${installCard()}<div id="upd"></div>${logoutBtn()}`;
  updatesHtml().then(h => $('#upd').innerHTML = h); loadMyFeedback(); loadOpen(); loadTrips();
}
async function topup() {
  try { const r = await api('POST', '/api/captain/topup',
      { amount: Number($('#t_amount').value), image: await fileB64($('#t_img')) });
    $('#t_msg').innerHTML = `<p class="good">${esc(r.note)}</p>`;
  } catch (e) { $('#t_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function loadOpen() {
  const el = $('#open_orders'); if (!el) return;
  try { const rows = await api('GET', '/api/captain/open-orders');
    el.innerHTML = rows.length ? rows.map(o => `<div class="order"><b>طلب من: ${esc(o.shop_name)}</b>
      <span class="muted">(${esc(o.origin_zone)})</span>
      <button class="gold" onclick="acceptOrder(${o.id})">قبول الطلب</button></div>`).join('')
      : '<p class="muted">لا طلبات متاحة الآن</p>';
  } catch (e) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function acceptOrder(id) {
  try { await api('POST', `/api/captain/orders/${id}/accept`, {}); loadOpen(); loadTrips(); }
  catch (e) { alert(e.message); }
}
async function loadTrips() {
  const el = $('#my_trips'); if (!el) return;
  try { const rows = await api('GET', '/api/captain/my-orders');
    el.innerHTML = rows.length ? rows.map(o => `<div class="order">
      <b>#${o.id} — ${esc(o.shop_name)}</b> <span class="badge gold">${esc(STATUS[o.status] || o.status)}</span>
      <p class="muted">${esc(o.items_text)}<br>من ${esc(o.origin_zone)} إلى ${esc(o.dest_zone)} — ${esc(o.address_desc || '')}
      ${o.admin_location_note ? '<br>ملحوظة الإدارة: ' + esc(o.admin_location_note) : ''}</p>
      <p>التوصيل: <b>${money(o.delivery_fee)}</b>${o.item_price ? ` — الطلب: <b>${money(o.item_price)}</b> — تستلم: <b>${money(o.item_price + o.delivery_fee)}</b>` : ''}</p>
      <p class="muted">العميل: ${esc(o.customer_phone)} ${o.cod_blocked ? '<span class="badge bad">دفع مقدم إلزامي</span>' : ''}</p>
      <div class="row">
        <a class="wa" style="flex:1" href="https://wa.me/249${o.customer_phone.replace(/^0/,'')}" target="_blank" rel="noopener">واتساب العميل</a>
        <a class="wa" style="flex:1;background:var(--teal)" target="_blank" rel="noopener"
           href="https://www.google.com/maps/search/?api=1&query=${o.admin_lat && o.admin_lng ? o.admin_lat + ',' + o.admin_lng :
             (o.cust_lat && o.cust_lng ? o.cust_lat + ',' + o.cust_lng : encodeURIComponent(o.dest_zone + ' بورتسودان'))}">موقع العميل</a>
      </div>
      ${o.status === 'accepted' ? `<label>سعر الطلب من المحل</label><input id="price_${o.id}" inputmode="numeric">
        <button class="gold" onclick="capPrice(${o.id})">إرسال السعر للعميل (لا تشترِ قبل موافقته)</button>` : ''}
      ${o.status === 'price_pending' ? '<p class="muted">بانتظار موافقة العميل على السعر…</p>' : ''}
      ${o.status === 'price_approved' ? `<button class="gold" onclick="capAct(${o.id},'purchased')">اشتريت الطلب</button>` : ''}
      ${o.status === 'purchased' ? `<button class="gold" onclick="capAct(${o.id},'delivered')">تم تسليم الطلب</button>` : ''}
      ${!['delivered','cancelled','dispute'].includes(o.status) ?
        `<button class="ghost small" onclick="capAct(${o.id},'cancel')">إلغاء/اعتذار</button>` : ''}
    </div>`).join('') : '<p class="muted">لا مشاوير بعد</p>';
  } catch (e) { el.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function capPrice(id) {
  try { const r = await api('POST', `/api/captain/orders/${id}/price`, { item_price: Number($('#price_' + id).value) });
    alert(r.note); loadTrips();
  } catch (e) { alert(e.message); }
}
async function capAct(id, act) {
  try { const r = await api('POST', `/api/captain/orders/${id}/${act}`, {});
    if (act === 'delivered') alert(`تم التسليم. العمولة المخصومة: ${money(r.commission)}`);
    else if (r.note) alert(r.note);
    loadTrips(); if (act === 'delivered') captainHome();
  } catch (e) { alert(e.message); }
}

// ---------- Admin (hidden route #admin, owner only) ----------
async function adminHome() {
  let ov;
  try { ov = await api('GET', '/api/admin/overview'); }
  catch {
    app.innerHTML = `<div class="card"><h2>إدارة وصّلها</h2>
    ${META.admin_setup_done ? `<label>كلمة السر</label><input id="a_pass" type="password">
      <button onclick="adminLogin()">دخول</button>`
      : `<p class="muted">أول مرة: اضبط كلمة سر الإدارة (عندك وحدك).</p>
      <label>كلمة سر جديدة</label><input id="a_pass" type="password">
      <button class="gold" onclick="adminSetup()">ضبط كلمة السر والدخول</button>`}
    <div id="a_msg"></div></div>${installCard()}`;
    return;
  }
  const s = ov.settings;
  app.innerHTML = `<div class="card"><h2>إدارة وصّلها</h2>
    <span class="badge gold">مراجعة طلبات: ${ov.pending_review}</span>
    <span class="badge">نزاعات: ${ov.disputes}</span>
    <span class="badge">كباتن معلقون: ${ov.pending_captains}</span>
    <span class="badge">شحن معلق: ${ov.pending_topups}</span>
    <span class="badge">آراء جديدة: ${ov.new_feedback}</span>
    <span class="badge ok">تم تسليمها: ${ov.delivered}</span>
    <p>صندوق العمولات: <b>${money(ov.commission_fund)}</b></p>
    <button class="ghost small" onclick="location.href='/api/admin/export'">تصدير البيانات JSON</button>
    <button class="ghost small" onclick="location.href='/api/admin/export-db'">نسخة قاعدة البيانات</button>
  </div>${installCard()}
  <div class="card"><h2>مراجعة الطلبات والطلبات</h2><div id="a_orders">…</div></div>
  <div class="card"><h2>الكباتن</h2><div id="a_caps">…</div></div>
  <div class="card"><h2>استرجاع رمز عميل</h2>
    <p class="muted">لو عميل نسي رمزه السري، حدّد له رمزًا جديدًا برقم هاتفه ثم أخبره به.</p>
    <label>رقم هاتف العميل</label><input id="rp_phone" inputmode="tel">
    <label>الرمز السري الجديد</label><input id="rp_pin" inputmode="numeric">
    <button class="gold" onclick="resetCustomerPin()">تعيين الرمز الجديد</button>
    <h3>حذف حساب تجريبي</h3>
    <p class="muted">يحذف حساب العميل والكابتن المسجلين برقم الهاتف أعلاه نهائيًا، وتبقى الإدارة كما هي.</p>
    <button class="bad" onclick="deleteTrialAccounts()">حذف حساب العميل والكابتن بهذا الرقم</button><div id="rp_msg"></div></div>
  <div class="card"><h2>طلبات شحن المحافظ</h2><div id="a_topups">…</div></div>
  <div class="card"><h2>الآراء والتقييم</h2><div id="a_fb">…</div>
    <h3>نشر تحديث</h3><label>العنوان</label><input id="u_title"><label>النص</label><textarea id="u_body"></textarea>
    <label>الجمهور</label><select id="u_aud"><option value="all">الكل</option><option value="customer">عملاء</option><option value="captain">كباتن</option></select>
    <button class="gold" onclick="postUpdate()">نشر التحديث</button></div>
  <div class="card"><h2>الإعدادات</h2>
    <label>نسبة العمولة %</label><input id="s_commission_pct" value="${esc(s.commission_pct)}">
    <div class="row"><div><label>بداية العمل</label><input id="s_work_start" value="${esc(s.work_start)}"></div>
    <div><label>نهاية العمل</label><input id="s_work_end" value="${esc(s.work_end)}"></div></div>
    <label>إيقاف استقبال الطلبات فورًا</label><select id="s_intake_paused">
      <option value="0" ${s.intake_paused==='0'?'selected':''}>يعمل</option><option value="1" ${s.intake_paused==='1'?'selected':''}>موقوف</option></select>
    <label>قبول كباتن جدد</label><select id="s_captains_open">
      <option value="1" ${s.captains_open==='1'?'selected':''}>مفتوح</option><option value="0" ${s.captains_open==='0'?'selected':''}>مقفول</option></select>
    <label>الحد الأدنى لشحن المحفظة</label><input id="s_min_topup" value="${esc(s.min_topup)}">
    <label>سقف الدفع المقدم (فوقه يلزم مقدم)</label><input id="s_prepaid_ceiling" value="${esc(s.prepaid_ceiling)}">
    <label>حساب بنكك</label><input id="s_bank_account" value="${esc(s.bank_account)}">
    <label>اسم صاحب الحساب</label><input id="s_bank_name" value="${esc(s.bank_name)}">
    <label>واتساب العمل</label><input id="s_whatsapp" value="${esc(s.whatsapp)}">
    <button class="gold" onclick="saveSettings()">حفظ الإعدادات</button><div id="s_msg"></div>
    <h3>تغيير كلمة السر</h3><label>الحالية</label><input id="s_cur" type="password">
    <label>الجديدة</label><input id="s_new" type="password">
    <button class="ghost" onclick="changePass()">تغيير</button>
  </div>${logoutBtn()}`;
  loadAdminOrders(); loadAdminCaps(); loadAdminTopups(); loadAdminFb();
}
async function adminLogin() {
  try { await api('POST', '/api/admin/login', { password: $('#a_pass').value }); ROLE='admin'; localStorage.setItem('ws_role', ROLE); render(); }
  catch (e) { $('#a_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function adminSetup() {
  try { await api('POST', '/api/admin/setup', { password: $('#a_pass').value }); ROLE='admin'; localStorage.setItem('ws_role', ROLE); META.admin_setup_done = true; render(); }
  catch (e) { $('#a_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
async function loadAdminOrders() {
  const rows = await api('GET', '/api/admin/orders');
  $('#a_orders').innerHTML = rows.length ? rows.map(o => `<div class="order">
    <b>#${o.id} — ${esc(o.shop_name)}</b> <span class="badge gold">${esc(STATUS[o.status] || o.status)}</span>
    <p class="muted">${esc(o.items_text)}<br>من ${esc(o.origin_zone)} إلى ${esc(o.dest_zone)} — ${esc(o.address_desc || '')}
    <br>العميل: ${esc(o.customer_phone)} (إلغاءات سابقة: ${o.cancellations}${o.cod_blocked ? ' — دفع مقدم إلزامي' : ''})
    ${o.captain_name ? `<br>الكابتن: ${esc(o.captain_name)} ${esc(o.captain_phone)}` : ''}
    ${o.item_price ? `<br>سعر الطلب: ${money(o.item_price)}` : ''}</p>
    ${o.status === 'pending_review' ? `
      <label>سعر التوصيل — حدّده حسب المكان</label>
      <input id="fee_${o.id}" value="${o.delivery_fee || ''}" placeholder="مثال: 10000" inputmode="numeric">
      <label>ملاحظة عن السعر (اختياري)</label><input id="fee_r_${o.id}">
      <label>تحديد المكان للكابتن (وصف/ملحوظة)</label><input id="loc_${o.id}" placeholder="مثال: جوار صيدلية كذا، الباب الأخضر">
      <div class="row"><button class="gold" onclick="adminApprove(${o.id})">اعتماد ونشر للكباتن</button>
      <button class="bad" onclick="adminReject(${o.id})">رفض</button></div>` :
      `<p>التوصيل: <b>${money(o.delivery_fee)}</b></p>`}
    ${o.status === 'dispute' ? `<p class="err">إلغاء بعد الشراء — قرارك:</p>
      <button class="small gold" onclick="dispute(${o.id},'compensate')">تعويض الكابتن من صندوق العمولات</button>
      <button class="small ghost" onclick="dispute(${o.id},'resell')">إعادة بيع بخصم</button>
      <button class="small bad" onclick="dispute(${o.id},'reject')">رفض الإلغاء</button>
      <label><input type="checkbox" id="block_${o.id}" style="width:auto"> حظر الدفع عند الاستلام لهذا العميل</label>` : ''}
  </div>`).join('') : '<p class="muted">لا طلبات</p>';
}
async function adminApprove(id) {
  await api('POST', `/api/admin/orders/${id}/approve`, { delivery_fee: Number($('#fee_' + id).value),
    fee_reason: $('#fee_r_' + id).value, location_note: $('#loc_' + id).value });
  adminHome();
}
async function adminReject(id) {
  const reason = prompt('سبب الرفض (يصل العميل):'); if (reason === null) return;
  await api('POST', `/api/admin/orders/${id}/reject`, { reason }); adminHome();
}
async function dispute(id, decision) {
  await api('POST', `/api/admin/orders/${id}/dispute`, { decision, block_cod: $('#block_' + id)?.checked });
  adminHome();
}
async function loadAdminCaps() {
  const rows = await api('GET', '/api/admin/captains');
  $('#a_caps').innerHTML = rows.length ? rows.map(c => `<div class="order">
    <b>${esc(c.name)}</b> <span class="badge">${esc(c.status)}</span>
    <p class="muted">${esc(c.phone)} — لوحة ${esc(c.plate)} — محفظة ${money(c.wallet)}</p>
    <details><summary>الوثائق</summary>
      <p class="muted">إثبات الشخصية</p><img class="doc" src="/api/admin/image/doc_id/${c.id}">
      <p class="muted">رخصة الموتر</p><img class="doc" src="/api/admin/image/doc_licence/${c.id}">
      <p class="muted">الاستيكر</p><img class="doc" src="/api/admin/image/doc_sticker/${c.id}">
    </details>
    ${c.status === 'pending' ? `<div class="row"><button class="gold" onclick="capDecide(${c.id},true)">اعتماد</button>
      <button class="bad" onclick="capDecide(${c.id},false)">رفض</button></div>` : ''}
  </div>`).join('') : '<p class="muted">لا كباتن</p>';
}
async function capDecide(id, approve) {
  const reason = approve ? '' : (prompt('سبب الرفض:') || '');
  await api('POST', `/api/admin/captains/${id}/decide`, { approve, reason }); adminHome();
}
async function loadAdminTopups() {
  const rows = await api('GET', '/api/admin/topups');
  $('#a_topups').innerHTML = rows.length ? rows.map(t => `<div class="order">
    <b>${esc(t.name)}</b> (${esc(t.phone)}) — شحن <b>${money(t.amount)}</b>
    <span class="badge">${esc(t.status)}</span>
    <img class="doc" src="/api/admin/image/topup/${t.id}">
    ${t.status === 'pending' ? `<div class="row"><button class="gold" onclick="topupDecide(${t.id},true)">اعتماد ونزول الرصيد</button>
      <button class="bad" onclick="topupDecide(${t.id},false)">رفض</button></div>` : ''}
  </div>`).join('') : '<p class="muted">لا طلبات شحن</p>';
}
async function topupDecide(id, approve) {
  const reason = approve ? '' : (prompt('سبب الرفض (يصل الكابتن):') || '');
  await api('POST', `/api/admin/topups/${id}/decide`, { approve, reason }); adminHome();
}
async function loadAdminFb() {
  const d = await api('GET', '/api/admin/feedback');
  $('#a_fb').innerHTML = `<p>متوسط التقييم: <b>${d.avg ?? '—'}</b> من 5</p>` +
    (d.rows.length ? d.rows.map(r => `<div class="order">
      <span class="badge">${esc(r.role === 'customer' ? 'عميل' : 'كابتن')}</span>
      <span class="badge">${esc(r.type)}</span>${r.rating ? `<span class="badge gold">${r.rating}★</span>` : ''}
      <p>${esc(r.text)}</p>
      <input id="fb_r_${r.id}" placeholder="ردك" value="${esc(r.admin_reply || '')}">
      <button class="small gold" onclick="fbReply(${r.id})">حفظ الرد</button></div>`).join('')
      : '<p class="muted">لا آراء بعد</p>');
}
async function fbReply(id) {
  await api('POST', `/api/admin/feedback/${id}/reply`, { reply: $('#fb_r_' + id).value, status: 'done' });
  adminHome();
}
async function postUpdate() {
  await api('POST', '/api/admin/updates', { title: $('#u_title').value, body: $('#u_body').value, audience: $('#u_aud').value });
  adminHome();
}
async function saveSettings() {
  const keys = ['commission_pct','work_start','work_end','intake_paused','captains_open','min_topup','prepaid_ceiling','bank_account','bank_name','whatsapp'];
  const body = {}; keys.forEach(k => body[k] = $('#s_' + k).value);
  await api('PUT', '/api/admin/settings', body);
  $('#s_msg').innerHTML = '<p class="good">حُفظت الإعدادات وتسري فورًا</p>';
  META = await api('GET', '/api/meta');
}
async function changePass() {
  try { await api('PUT', '/api/admin/settings', { current_password: $('#s_cur').value, new_password: $('#s_new').value });
    alert('تغيرت كلمة السر');
  } catch (e) { alert(e.message); }
}

// ---------- Router ----------
async function render() {
  META = await api('GET', '/api/meta');
  if (location.hash === '#admin' || ROLE_PARAM === 'admin' || ROLE === 'admin') return adminHome();
  const want = ROLE_PARAM || (location.hash === '#captain' ? 'captain' : location.hash === '#customer' ? 'customer' : '');
  if (ROLE === 'customer' && want !== 'captain') {
    try { await api('GET', '/api/customer/orders'); return customerHome(); }
    catch { ROLE = ''; localStorage.removeItem('ws_role'); }
  }
  if (ROLE === 'captain' && want !== 'customer') return captainHome();
  home();
}
window.addEventListener('hashchange', render);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
async function resetCustomerPin() {
  try {
    await api('POST', '/api/admin/customers/reset-pin', { phone: $('#rp_phone').value, pin: $('#rp_pin').value });
    $('#rp_msg').innerHTML = '<p class="ok">تم تعيين الرمز الجديد — أخبر العميل به ليدخل به.</p>';
  } catch (e) { $('#rp_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

async function deleteTrialAccounts() {
  if (!confirm('حذف حساب العميل والكابتن بهذا الرقم نهائيًا؟')) return;
  try {
    const r = await api('POST', '/api/admin/accounts/delete', { phone: $('#rp_phone').value });
    $('#rp_msg').innerHTML = `<p class="ok">تم حذف: ${esc((r.deleted || []).join(' + '))}. الإدارة باقية كما هي.</p>`;
  } catch (e) { $('#rp_msg').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
