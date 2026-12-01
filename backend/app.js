import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Allowed staff status changes. Anything else is rejected.
const TRANSITIONS = {
  PAID: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'],
  READY: ['COLLECTED'],
};

const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const today = () => new Date().toISOString().slice(0, 10);
const maskPhone = (p) => p.slice(0, 2) + 'XXXXX' + p.slice(-3);

export function createApp(db, cfg) {
  const razorpayOn = Boolean(cfg.razorpayKeyId && cfg.razorpayKeySecret);
  const staffCookie = hmac(cfg.staffPin, 'staff-session');
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  // ---------- helpers ----------
  const getOrdering = () => db.prepare("SELECT value FROM settings WHERE key='ordering_open'").get().value === '1';

  function itemsOf(orderId) {
    return db.prepare('SELECT name, quantity, unit_price FROM order_items WHERE order_id = ?').all(orderId);
  }

  // Idempotent: a repeated webhook or verify call changes nothing the second time.
  function markPaid(orderId, paymentId) {
    const r = db
      .prepare(
        "UPDATE orders SET status='PAID', paid_at=?, razorpay_payment_id=COALESCE(?, razorpay_payment_id) WHERE id=? AND status='PENDING_PAYMENT'"
      )
      .run(Date.now(), paymentId ?? null, orderId);
    return r.changes > 0;
  }

  function nextCode(day) {
    const n = db.prepare('SELECT COUNT(*) AS n FROM orders WHERE day = ?').get(day).n + 1;
    return String(n).padStart(3, '0');
  }

  // Simple per-IP limiter for order creation
  const hits = new Map();
  function limited(ip) {
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
    arr.push(now);
    hits.set(ip, arr);
    return arr.length > 10;
  }

  // ---------- Razorpay webhook (needs the raw body, so it goes before express.json) ----------
  app.post('/api/payments/webhook', express.raw({ type: '*/*', limit: '100kb' }), (req, res) => {
    if (!cfg.razorpayWebhookSecret) return res.status(404).end();
    const sig = req.get('X-Razorpay-Signature') || '';
    const expected = hmac(cfg.razorpayWebhookSecret, req.body);
    if (!safeEqual(sig, expected)) return res.status(400).json({ error: 'bad signature' });
    try {
      const event = JSON.parse(req.body.toString('utf8'));
      if (event.event === 'payment.captured' || event.event === 'order.paid') {
        const p = event.payload?.payment?.entity;
        if (p?.order_id) {
          const o = db.prepare('SELECT id FROM orders WHERE razorpay_order_id = ?').get(p.order_id);
          if (o) markPaid(o.id, p.id);
        }
      }
    } catch {
      return res.status(400).json({ error: 'bad body' });
    }
    res.json({ ok: true });
  });

  app.use(express.json({ limit: '20kb' }));

  // ---------- Customer API ----------
  app.get('/api/menu', (req, res) => {
    const items = db
      .prepare('SELECT id, name, category, price, is_available FROM menu_items ORDER BY category, id')
      .all();
    res.json({ orderingOpen: getOrdering(), items });
  });

  app.post('/api/orders', async (req, res) => {
    if (limited(req.ip)) return res.status(429).json({ error: 'Too many requests, wait a minute.' });
    if (!getOrdering()) return res.status(403).json({ error: 'Ordering is closed right now.' });

    const { phone, items } = req.body ?? {};
    if (!/^[6-9]\d{9}$/.test(String(phone ?? ''))) {
      return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
    }
    if (!Array.isArray(items) || items.length === 0 || items.length > 20) {
      return res.status(400).json({ error: 'Your cart is empty.' });
    }

    // Prices always come from the database, never from the client.
    const lines = [];
    let total = 0;
    const seen = new Set();
    for (const it of items) {
      const id = Number(it?.id);
      const qty = Number(it?.qty);
      if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 10 || seen.has(id)) {
        return res.status(400).json({ error: 'Invalid cart.' });
      }
      seen.add(id);
      const m = db.prepare('SELECT id, name, price, is_available FROM menu_items WHERE id = ?').get(id);
      if (!m || !m.is_available) {
        return res.status(409).json({ error: `${m ? m.name : 'An item'} is not available.` });
      }
      lines.push({ m, qty });
      total += m.price * qty;
    }

    const token = crypto.randomUUID();
    const day = today();
    let orderId, code;
    db.exec('BEGIN IMMEDIATE');
    try {
      code = nextCode(day);
      orderId = Number(
        db
          .prepare('INSERT INTO orders (token, code, day, total, phone, created_at) VALUES (?,?,?,?,?,?)')
          .run(token, code, day, total, phone, Date.now()).lastInsertRowid
      );
      const ins = db.prepare('INSERT INTO order_items (order_id, menu_item_id, name, unit_price, quantity) VALUES (?,?,?,?,?)');
      for (const { m, qty } of lines) ins.run(orderId, m.id, m.name, m.price, qty);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      console.error(e);
      return res.status(500).json({ error: 'Could not create order.' });
    }

    const out = { token, code, amount: total, currency: 'INR', mock: !razorpayOn };
    if (razorpayOn) {
      try {
        const r = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Basic ' + Buffer.from(`${cfg.razorpayKeyId}:${cfg.razorpayKeySecret}`).toString('base64'),
          },
          body: JSON.stringify({ amount: total, currency: 'INR', receipt: `o${orderId}` }),
        });
        const data = await r.json();
        if (!r.ok) throw new Error(JSON.stringify(data));
        db.prepare('UPDATE orders SET razorpay_order_id = ? WHERE id = ?').run(data.id, orderId);
        out.razorpayOrderId = data.id;
        out.keyId = cfg.razorpayKeyId;
      } catch (e) {
        console.error('Razorpay order failed', e);
        db.prepare("UPDATE orders SET status='EXPIRED' WHERE id = ?").run(orderId);
        return res.status(502).json({ error: 'Payment service unavailable. Try again.' });
      }
    }
    res.status(201).json(out);
  });

  app.get('/api/orders/:token', (req, res) => {
    const o = db
      .prepare('SELECT id, code, status, total, created_at FROM orders WHERE token = ?')
      .get(req.params.token);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    res.json({ code: o.code, status: o.status, total: o.total, items: itemsOf(o.id) });
  });

  // Dev only: the fake Pay button. Disabled as soon as real Razorpay keys are set.
  app.post('/api/orders/:token/mock-pay', (req, res) => {
    if (razorpayOn) return res.status(404).end();
    const o = db.prepare('SELECT id FROM orders WHERE token = ?').get(req.params.token);
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    markPaid(o.id, null);
    res.json({ ok: true });
  });

  // Called by the browser after Razorpay checkout; the webhook is the backup.
  app.post('/api/payments/verify', (req, res) => {
    if (!razorpayOn) return res.status(404).end();
    const { token, razorpay_payment_id: pid, razorpay_signature: sig } = req.body ?? {};
    const o = db.prepare('SELECT id, razorpay_order_id FROM orders WHERE token = ?').get(String(token ?? ''));
    if (!o?.razorpay_order_id || !pid) return res.status(400).json({ error: 'Bad request.' });
    const expected = hmac(cfg.razorpayKeySecret, `${o.razorpay_order_id}|${pid}`);
    if (!safeEqual(sig ?? '', expected)) return res.status(400).json({ error: 'Payment could not be verified.' });
    markPaid(o.id, String(pid));
    res.json({ ok: true });
  });

  // Public: only the short codes of orders ready to collect (for the big counter display)
  app.get('/api/ready', (req, res) => {
    const rows = db.prepare("SELECT code FROM orders WHERE status='READY' ORDER BY paid_at").all();
    res.json({ codes: rows.map((r) => r.code) });
  });

  // ---------- Staff ----------
  app.post('/api/staff/login', (req, res) => {
    if (!safeEqual(String(req.body?.pin ?? ''), cfg.staffPin)) {
      return res.status(401).json({ error: 'Wrong PIN.' });
    }
    res.cookie('staff', staffCookie, { httpOnly: true, sameSite: 'strict', secure: cfg.secureCookies, maxAge: 12 * 3600 * 1000 });
    res.json({ ok: true });
  });

  app.post('/api/staff/logout', (req, res) => {
    res.clearCookie('staff');
    res.json({ ok: true });
  });

  function requireStaff(req, res, next) {
    const c = /(?:^|;\s*)staff=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!c || !safeEqual(c, staffCookie)) return res.status(401).json({ error: 'Login required.' });
    next();
  }

  app.get('/api/staff/me', requireStaff, (req, res) => res.json({ ok: true }));

  app.get('/api/staff/orders', requireStaff, (req, res) => {
    const rows = db
      .prepare("SELECT id, code, status, total, phone, paid_at FROM orders WHERE status IN ('PAID','PREPARING','READY') ORDER BY paid_at")
      .all();
    const orders = rows.map((o) => ({ ...o, phone: maskPhone(o.phone), items: itemsOf(o.id) }));
    // "Popcorn x34": totals across everything not yet ready
    const totals = {};
    for (const o of orders) {
      if (o.status === 'READY') continue;
      for (const i of o.items) totals[i.name] = (totals[i.name] || 0) + i.quantity;
    }
    res.json({ orders, totals });
  });

  app.patch('/api/staff/orders/:id/status', requireStaff, (req, res) => {
    const o = db.prepare('SELECT id, status FROM orders WHERE id = ?').get(Number(req.params.id));
    if (!o) return res.status(404).json({ error: 'Order not found.' });
    const next = req.body?.status;
    if (!TRANSITIONS[o.status]?.includes(next)) {
      return res.status(409).json({ error: `Cannot change ${o.status} to ${next}.` });
    }
    // Compare-and-set so two staff screens can't both apply a change
    const r = db.prepare('UPDATE orders SET status = ? WHERE id = ? AND status = ?').run(next, o.id, o.status);
    if (!r.changes) return res.status(409).json({ error: 'Order changed, refresh.' });
    res.json({ ok: true });
  });

  // ---------- Admin (same PIN) ----------
  app.get('/api/admin/menu', requireStaff, (req, res) => {
    res.json({
      orderingOpen: getOrdering(),
      items: db.prepare('SELECT id, name, category, price, is_available FROM menu_items ORDER BY category, id').all(),
    });
  });

  app.post('/api/admin/menu', requireStaff, (req, res) => {
    const { name, category, price } = req.body ?? {};
    const paise = Math.round(Number(price) * 100);
    if (!String(name ?? '').trim() || !(paise > 0)) return res.status(400).json({ error: 'Name and price are required.' });
    db.prepare('INSERT INTO menu_items (name, category, price) VALUES (?,?,?)').run(
      String(name).trim().slice(0, 80),
      String(category || 'Snacks').trim().slice(0, 40),
      paise
    );
    res.status(201).json({ ok: true });
  });

  app.patch('/api/admin/menu/:id', requireStaff, (req, res) => {
    const { is_available, price } = req.body ?? {};
    const id = Number(req.params.id);
    if (is_available !== undefined) {
      db.prepare('UPDATE menu_items SET is_available = ? WHERE id = ?').run(is_available ? 1 : 0, id);
    }
    if (price !== undefined) {
      const paise = Math.round(Number(price) * 100);
      if (!(paise > 0)) return res.status(400).json({ error: 'Bad price.' });
      db.prepare('UPDATE menu_items SET price = ? WHERE id = ?').run(paise, id);
    }
    res.json({ ok: true });
  });

  app.put('/api/admin/ordering', requireStaff, (req, res) => {
    db.prepare("UPDATE settings SET value = ? WHERE key = 'ordering_open'").run(req.body?.open ? '1' : '0');
    res.json({ ok: true });
  });

  // ---------- Housekeeping ----------
  const expire = () =>
    db
      .prepare("UPDATE orders SET status='EXPIRED' WHERE status='PENDING_PAYMENT' AND created_at < ?")
      .run(Date.now() - cfg.paymentTimeoutMin * 60_000);
  app.locals.expire = expire;
  app.locals.timer = setInterval(expire, 60_000);
  app.locals.timer.unref();

  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use(express.static(path.join(__dirname, '..', 'frontend'), { extensions: ['html'] }));

  return app;
}
