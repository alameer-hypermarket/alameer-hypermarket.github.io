// Telegram order notifications. Bot token lives only in the TELEGRAM_BOT_TOKEN secret.
// Destination chat id is stored in the public store config (admin editable): telegramChatId.
//
// The message body is built HERE, never by the browser. The client sends product ids and
// quantities only; product names and prices come from the public catalog, every free-form
// field is capped and stripped of control characters, and any "text" field a client sends is
// ignored. A stranger with a valid (anonymous) token can therefore no longer make the bot say
// whatever they like, and a tampered cart total cannot reach the notification.
const API_KEY = 'AIzaSyCDj7uwEHPtw-PtOayhSPdpcaGyZpJHcJ4';
const PROJECT = 'alameer-hypermarket-store';
const ADMIN_EMAIL = 'admin@alameer-hypermarket.app';
const CATALOG_URL = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/artifacts/al-ameer-hypermarket/public/data/config/catalog?key=' + API_KEY;
const PAY_LABELS = { cash: 'كاش عند الاستلام', wallet: 'محفظة إلكترونية', instapay: 'إنستاباي (InstaPay)' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function clean(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim().slice(0, max);
}
function int(v, lo, hi) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : 0;
}

async function lookup(idToken) {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 4000) return null;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + API_KEY, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken })
  });
  if (!r.ok) return null;
  const d = await r.json();
  return (d.users && d.users[0]) || null;
}

async function catalog() {
  try {
    const r = await fetch(CATALOG_URL);
    if (!r.ok) return null;
    const d = await r.json();
    const js = d.fields && d.fields.json && d.fields.json.stringValue;
    if (!js) return null;
    const o = JSON.parse(js);
    const map = {};
    for (const p of (o.products || [])) {
      map[String(p.id)] = { name: clean(String(p.name == null ? '' : p.name), 90), price: Number(p.price) || 0 };
    }
    return { map, storeName: clean(String((o.config && o.config.storeName) || 'هايبر ماركت الأمير'), 60) };
  } catch (e) { return null; }
}

// Builds the notification from the catalog. Returns null when the order is not usable.
function buildOrderText(cat, order) {
  if (!cat || !order || typeof order !== 'object') return null;
  const items = Array.isArray(order.items) ? order.items.slice(0, 40) : [];
  const lines = [];
  let subtotal = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const p = cat.map[String(it.id == null ? '' : it.id)];
    const qty = int(it.qty, 1, 99);
    if (!p || !qty || p.price <= 0) continue;
    const line = p.price * qty;
    subtotal += line;
    lines.push((lines.length + 1) + '. ' + p.name + ' × ' + qty + ' = ' + line + ' ج.م');
  }
  if (!lines.length || subtotal <= 0) return null;

  const num = clean(String(order.num == null ? '' : order.num), 24);
  const name = clean(order.name, 80);
  const phone = clean(order.phone, 24);
  const address = clean(order.address, 200);
  const landmark = clean(order.landmark, 100);
  const notes = clean(order.notes, 300);
  const pay = PAY_LABELS[clean(order.pay, 12)] || PAY_LABELS.cash;
  if (name.length < 3 || phone.replace(/\D/g, '').length < 8 || address.length < 4) return null;

  const text = [
    '🛒 طلب جديد - ' + cat.storeName,
    '━━━━━━━━━━━━━━',
    'رقم الأوردر: #' + (num || 'بدون رقم'),
    'الاسم: ' + name,
    'الموبايل: ' + phone,
    'العنوان: ' + address,
    landmark ? 'علامة مميزة: ' + landmark : '',
    notes ? 'ملاحظات العميل: ' + notes : '',
    'طريقة الدفع: ' + pay,
    '━━━━━━━━━━━━━━',
    'الأصناف المطلوبة:',
    ...lines,
    '━━━━━━━━━━━━━━',
    'قيمة المنتجات: ' + subtotal + ' ج.م',
    'توصيل: يتحدد بعد تأكيد العنوان',
    'الإجمالي (بدون التوصيل): ' + subtotal + ' ج.م'
  ].filter(l => l !== '').join('\n');

  return { text, subtotal, count: lines.length };
}

async function configChatId(env) {
  const cache = caches.default;
  const ck = new Request('https://cache.internal/tg-chat-id');
  try {
    const hit = await cache.match(ck);
    if (hit) { const v = (await hit.text()).trim(); if (v) return v; }
  } catch (e) {}
  try {
    const u = 'https://firestore.googleapis.com/v1/projects/' + PROJECT + '/databases/(default)/documents/artifacts/al-ameer-hypermarket/public/data/config/main?key=' + API_KEY;
    const r = await fetch(u);
    if (r.ok) {
      const d = await r.json();
      const v = d.fields && d.fields.telegramChatId && d.fields.telegramChatId.stringValue;
      if (v) {
        try { await cache.put(ck, new Response(v.trim(), { headers: { 'cache-control': 'max-age=300' } })); } catch (e) {}
        return v.trim();
      }
    }
  } catch (e) {}
  return (env.TELEGRAM_CHAT_ID || '').trim();
}

async function tg(env, method, body) {
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {})
  });
  return r.json().catch(() => ({ ok: false }));
}

// Telegram allows ~1 message/second per chat; on a burst it answers 429 with retry_after. Wait and retry once.
async function tgSend(env, body) {
  let res = await tg(env, 'sendMessage', body);
  if (!res.ok && res.error_code === 429) {
    const wait = Math.min(Number(res.parameters && res.parameters.retry_after) || 1, 5);
    await new Promise(r => setTimeout(r, wait * 1000));
    res = await tg(env, 'sendMessage', body);
  }
  return res;
}

export async function onRequestPost({ request, env }) {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'not_configured' }, 500);
  let b;
  try { b = await request.json(); } catch (e) { return json({ ok: false, error: 'bad_json' }, 400); }
  if (!b || typeof b !== 'object') return json({ ok: false, error: 'bad_json' }, 400);
  const user = await lookup(b.idToken);
  if (!user) return json({ ok: false, error: 'unauthorized' }, 401);
  const isAdmin = (user.email || '').toLowerCase() === ADMIN_EMAIL;

  if (b.type === 'order') {
    // Note: b.text is deliberately never read. The text below is assembled from the catalog.
    const cat = await catalog();
    const built = buildOrderText(cat, b.order);
    if (!built) return json({ ok: false, error: 'bad_order' }, 400);
    // Spam guard: at most 8 order notifications per 10 minutes per IP, and about 50 per 10 minutes across everyone,
    // so a burst or load test cannot flood the owner's Telegram. Orders are still saved on the device; only the ping is skipped.
    try {
      const ip = request.headers.get('cf-connecting-ip') || 'x';
      const gk = new Request('https://cache.internal/rl-all');
      const gh = await caches.default.match(gk);
      const g = gh ? (parseInt(await gh.text(), 10) || 0) : 0;
      if (g >= 50) return json({ ok: false, error: 'rate_limited' }, 429);
      const ck = new Request('https://cache.internal/rl/' + encodeURIComponent(ip));
      const hit = await caches.default.match(ck);
      const n = hit ? (parseInt(await hit.text(), 10) || 0) : 0;
      if (n >= 8) return json({ ok: false, error: 'rate_limited' }, 429);
      await caches.default.put(gk, new Response(String(g + 1), { headers: { 'cache-control': 'max-age=600' } }));
      await caches.default.put(ck, new Response(String(n + 1), { headers: { 'cache-control': 'max-age=600' } }));
    } catch (e) {}
    const chat = await configChatId(env);
    if (!chat) return json({ ok: false, error: 'no_chat' }, 200);
    const res = await tgSend(env, { chat_id: chat, text: built.text, disable_web_page_preview: true });
    return json({ ok: !!res.ok });
  }
  if (!isAdmin) return json({ ok: false, error: 'forbidden' }, 403);

  if (b.type === 'test') {
    const chat = clean(String(b.chatId || ''), 40) || await configChatId(env);
    if (!chat) return json({ ok: false, error: 'no_chat' }, 200);
    const res = await tg(env, 'sendMessage', { chat_id: chat, text: '✅ تجربة: إشعارات الأوردرات الجديدة شغالة على الشات ده.' });
    return json({ ok: !!res.ok, description: res.description || '' });
  }
  if (b.type === 'detect') {
    const res = await tg(env, 'getUpdates', { limit: 20, timeout: 0 });
    const seen = {};
    for (const u of (res.result || [])) {
      const m = u.message || u.channel_post || (u.my_chat_member && { chat: u.my_chat_member.chat });
      if (m && m.chat) seen[m.chat.id] = { id: String(m.chat.id), name: m.chat.title || [m.chat.first_name, m.chat.last_name].filter(Boolean).join(' ') || m.chat.username || '' };
    }
    return json({ ok: !!res.ok, chats: Object.values(seen) });
  }
  return json({ ok: false, error: 'bad_type' }, 400);
}
