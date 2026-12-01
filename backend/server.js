import { openDb } from './db.js';
import { createApp } from './app.js';

const cfg = {
  staffPin: process.env.STAFF_PIN || '1234',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  paymentTimeoutMin: Number(process.env.ORDER_PAYMENT_TIMEOUT_MIN) || 10,
  secureCookies: process.env.NODE_ENV === 'production',
};

if (process.env.NODE_ENV === 'production' && cfg.staffPin === '1234') {
  console.error('Refusing to start: set a real STAFF_PIN in production.');
  process.exit(1);
}

const port = Number(process.env.PORT) || 3000;
const app = createApp(openDb(process.env.DB_FILE || 'orders.db'), cfg);
app.listen(port, () => {
  console.log(`Running on http://localhost:${port}`);
  console.log(cfg.razorpayKeyId ? 'Payments: Razorpay' : 'Payments: FAKE (dev mode, no Razorpay keys set)');
});
