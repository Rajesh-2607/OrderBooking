# 🎭 Theatre Interval – Scan & Order (pickup pilot)

Customers scan a QR code, order snacks, pay by UPI, and collect at the counter using a short order code. No queue. This is the **simple pilot version**: one theatre, pickup only, one Node server.

## How it works

```
Customer: scan QR → pick items → enter phone → pay → get code (e.g. 047) → watch status
Kitchen:  sees paid orders + item totals ("Popcorn ×34") → Preparing → READY
Counter:  big screen of READY codes → tap a code when handed over
Admin:    mark items sold out, change prices, add items, open/close ordering
```

Order status: `PENDING_PAYMENT → PAID → PREPARING → READY → COLLECTED`
(plus `EXPIRED` if unpaid after 10 min, and `CANCELLED` by staff). Orders reach the kitchen **only after payment**.

## Run it

Needs Node 22.5+ (built-in SQLite). No database to install.

```bash
npm install
cp .env.example .env     # set STAFF_PIN
npm start                # http://localhost:3000
npm test
```

| Page | URL | Who |
|---|---|---|
| Customer | `/` | Print this link as the QR code |
| Kitchen | `/kitchen` | Staff PIN |
| Counter | `/counter` | Staff PIN (put on a screen facing customers) |
| Admin | `/admin` | Staff PIN |

With no Razorpay keys set, a **fake Pay button** is used so you can try the whole flow. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` to take real payments. Point the Razorpay webhook (`payment.captured`) at `/api/payments/webhook`.

## Safety built in
- Prices are always read from the database; the client never sends one.
- Payment is confirmed by Razorpay signature (browser callback **and** webhook). Receiving either twice is harmless.
- Order links use random UUIDs. Only valid status changes are accepted.
- Staff pages need the PIN (HttpOnly cookie). Phone numbers are masked on staff screens.
- Orders are rate limited per IP. The server refuses to start in production with the default PIN.

## Files

```
backend/
  server.js     start-up, config
  app.js        all routes and rules
  db.js         SQLite tables + sample menu
  app.test.js   tests
frontend/       the four pages (plain HTML/JS, no build step)
  style.css     shared light theme
  ui.js         small helpers shared by the pages (icons, price format)
  staff.js      staff login and navigation, shared by the staff pages
render.yaml     one-click deploy config for Render
```

Run all `npm` commands from the project root. One server serves both the API and the pages.

## Live demo
https://scan-and-order-demo.onrender.com/ (sample menu, fake payments, staff PIN `1234`).
It runs on Render's free plan, so the first visit after idle can take about a minute, and orders reset on restart.

## Deploying
`render.yaml` deploys the demo as is (Render: New → Blueprint → pick this repo). For a real pilot, change these settings:
- `NODE_ENV=production` (turns on secure cookies and refuses the default PIN)
- a real `STAFF_PIN`
- the three `RAZORPAY_*` keys
- a persistent disk and `DB_FILE` pointing at it, because the demo's database lives in `/tmp` and is lost on restart

## Known limits (deliberate, for the pilot)
- **Refunds are manual** (Razorpay dashboard). Cancelling an order in the kitchen screen reminds staff.
- If someone pays after an order has expired, the money is taken but the order stays expired: refund it manually.
- One shared staff PIN, no per-user accounts or audit log.
- Updates use 3-second polling, not websockets.
- The phone number is not verified by OTP.
- Back up `orders.db` yourself, and run one server instance only.

## Next, if the pilot works
Seat delivery, WhatsApp "ready" alerts, per-show ordering windows, per-staff logins and automatic refunds.
