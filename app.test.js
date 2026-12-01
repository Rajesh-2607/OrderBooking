import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from './db.js';
import { createApp } from './app.js';

const baseCfg = { staffPin: '4321', paymentTimeoutMin: 10, secureCookies: false,
  razorpayKeyId: '', razorpayKeySecret: '', razorpayWebhookSecret: '' };

async function start(cfgOver = {}) {
  const db = openDb(':memory:');
  const app = createApp(db, { ...baseCfg, ...cfgOver });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, method = 'GET', body, cookie) => {
    const res = await fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})), res };
  };
  const login = async () => (await call('/api/staff/login', 'POST', { pin: '4321' })).res.headers.get('set-cookie').split(';')[0];
  const close = () => { clearInterval(app.locals.timer); server.close(); db.close(); };
  return { db, app, url, call, login, close };
}

const phone = '9876543210';

test('server calculates the price, client cannot send one', async () => {
  const t = await start();
  const r = await t.call('/api/orders', 'POST', { phone, items: [{ id: 1, qty: 2 }], price: 1, total: 1 });
  assert.equal(r.status, 201);
  assert.equal(r.body.amount, 30000); // 2 x 150.00 in paise
  t.close();
});

test('bad phone, empty cart, bad qty and unknown item are rejected', async () => {
  const t = await start();
  assert.equal((await t.call('/api/orders', 'POST', { phone: '123', items: [{ id: 1, qty: 1 }] })).status, 400);
  assert.equal((await t.call('/api/orders', 'POST', { phone, items: [] })).status, 400);
  assert.equal((await t.call('/api/orders', 'POST', { phone, items: [{ id: 1, qty: 99 }] })).status, 400);
  assert.equal((await t.call('/api/orders', 'POST', { phone, items: [{ id: 9999, qty: 1 }] })).status, 409);
  t.close();
});

test('sold-out items and closed ordering are rejected', async () => {
  const t = await start();
  const cookie = await t.login();
  await t.call('/api/admin/menu/1', 'PATCH', { is_available: false }, cookie);
  assert.equal((await t.call('/api/orders', 'POST', { phone, items: [{ id: 1, qty: 1 }] })).status, 409);
  await t.call('/api/admin/ordering', 'PUT', { open: false }, cookie);
  assert.equal((await t.call('/api/orders', 'POST', { phone, items: [{ id: 2, qty: 1 }] })).status, 403);
  t.close();
});

test('unpaid order never reaches the kitchen; paying twice is harmless', async () => {
  const t = await start();
  const cookie = await t.login();
  const o = (await t.call('/api/orders', 'POST', { phone, items: [{ id: 2, qty: 1 }] })).body;
  assert.equal((await t.call('/api/staff/orders', 'GET', undefined, cookie)).body.orders.length, 0);
  await t.call(`/api/orders/${o.token}/mock-pay`, 'POST');
  await t.call(`/api/orders/${o.token}/mock-pay`, 'POST');
  const k = (await t.call('/api/staff/orders', 'GET', undefined, cookie)).body;
  assert.equal(k.orders.length, 1);
  assert.equal(k.orders[0].phone, '98XXXXX210');
  assert.deepEqual(k.totals, { 'Salted Popcorn (Large)': 1 });
  t.close();
});

test('status changes follow the allowed path only', async () => {
  const t = await start();
  const cookie = await t.login();
  const o = (await t.call('/api/orders', 'POST', { phone, items: [{ id: 4, qty: 1 }] })).body;
  await t.call(`/api/orders/${o.token}/mock-pay`, 'POST');
  const id = (await t.call('/api/staff/orders', 'GET', undefined, cookie)).body.orders[0].id;
  const set = (status) => t.call(`/api/staff/orders/${id}/status`, 'PATCH', { status }, cookie);
  assert.equal((await set('COLLECTED')).status, 409); // PAID -> COLLECTED not allowed
  assert.equal((await set('READY')).status, 409);     // must prepare first
  assert.equal((await set('PREPARING')).status, 200);
  assert.equal((await set('READY')).status, 200);
  assert.deepEqual((await t.call('/api/ready')).body.codes, [o.code]);
  assert.equal((await set('PREPARING')).status, 409); // no going back
  assert.equal((await set('COLLECTED')).status, 200);
  assert.deepEqual((await t.call('/api/ready')).body.codes, []);
  t.close();
});

test('staff and admin routes need login', async () => {
  const t = await start();
  assert.equal((await t.call('/api/staff/orders')).status, 401);
  assert.equal((await t.call('/api/admin/menu')).status, 401);
  assert.equal((await t.call('/api/admin/ordering', 'PUT', { open: false })).status, 401);
  assert.equal((await t.call('/api/staff/login', 'POST', { pin: 'nope' })).status, 401);
  assert.equal((await t.call('/api/staff/orders', 'GET', undefined, 'staff=forged')).status, 401);
  t.close();
});

test('order codes are unique and sequential per day', async () => {
  const t = await start();
  const a = (await t.call('/api/orders', 'POST', { phone, items: [{ id: 2, qty: 1 }] })).body;
  const b = (await t.call('/api/orders', 'POST', { phone, items: [{ id: 2, qty: 1 }] })).body;
  assert.equal(a.code, '001');
  assert.equal(b.code, '002');
  t.close();
});

test('unpaid orders expire', async () => {
  const t = await start({ paymentTimeoutMin: -1 }); // everything is already too old
  const o = (await t.call('/api/orders', 'POST', { phone, items: [{ id: 2, qty: 1 }] })).body;
  assert.equal((await t.call('/api/orders/' + o.token)).body.status, 'PENDING_PAYMENT');
  t.app.locals.expire();
  assert.equal((await t.call('/api/orders/' + o.token)).body.status, 'EXPIRED');
  t.close();
});

test('razorpay: webhook signature checked, duplicate delivery harmless, verify checks signature', async () => {
  const secret = 'whsec';
  const keySecret = 'keysecret';
  const t = await start({ razorpayKeyId: 'rzp_test', razorpayKeySecret: keySecret, razorpayWebhookSecret: secret });
  const cookie = await t.login();
  // Fake a created order (skip the real Razorpay call) by inserting directly
  t.db.prepare("INSERT INTO orders (token, code, day, total, phone, razorpay_order_id, created_at) VALUES ('tok','001','2026-01-01',100,?,'order_X',?)").run(phone, Date.now());
  t.db.prepare("INSERT INTO order_items VALUES (1,1,'Popcorn',100,1)").run();

  const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_X' } } } });
  const sign = (s, body) => crypto.createHmac('sha256', s).update(body).digest('hex');
  const hook = (body, sig) => fetch(t.url + '/api/payments/webhook', { method: 'POST', headers: { 'X-Razorpay-Signature': sig }, body });

  // tampered signature
  let r = await t.call('/api/payments/webhook', 'POST', payload);
  assert.equal(r.status, 400);
  assert.equal((await t.call('/api/staff/orders', 'GET', undefined, cookie)).body.orders.length, 0);

  // valid signature marks paid; same webhook delivered twice is harmless
  assert.equal((await hook(payload, 'deadbeef')).status, 400);
  assert.equal((await hook(payload, sign(secret, payload))).status, 200);
  assert.equal((await hook(payload, sign(secret, payload))).status, 200);
  assert.equal((await t.call('/api/staff/orders', 'GET', undefined, cookie)).body.orders.length, 1);
  t.db.prepare("UPDATE orders SET status='PENDING_PAYMENT', razorpay_payment_id=NULL WHERE token='tok'").run();

  // mock-pay is disabled when Razorpay is on
  assert.equal((await t.call('/api/orders/tok/mock-pay', 'POST')).status, 404);

  // bad verify signature
  assert.equal((await t.call('/api/payments/verify', 'POST', { token: 'tok', razorpay_payment_id: 'pay_1', razorpay_signature: 'x' })).status, 400);

  // good verify signature marks paid, repeat is harmless
  const good = sign(keySecret, 'order_X|pay_1');
  assert.equal((await t.call('/api/payments/verify', 'POST', { token: 'tok', razorpay_payment_id: 'pay_1', razorpay_signature: good })).status, 200);
  assert.equal((await t.call('/api/payments/verify', 'POST', { token: 'tok', razorpay_payment_id: 'pay_1', razorpay_signature: good })).status, 200);
  assert.equal((await t.call('/api/staff/orders', 'GET', undefined, cookie)).body.orders.length, 1);
  t.close();
});
