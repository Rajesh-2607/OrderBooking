import { DatabaseSync } from 'node:sqlite';

export function openDb(file = 'orders.db') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Snacks',
      price INTEGER NOT NULL CHECK (price > 0),      -- paise
      is_available INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,                    -- unguessable, used by the customer
      code TEXT NOT NULL,                            -- short code shown on the counter, e.g. 047
      day TEXT NOT NULL,                             -- YYYY-MM-DD, codes restart daily
      status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
      total INTEGER NOT NULL,                        -- paise
      phone TEXT NOT NULL,
      razorpay_order_id TEXT,
      razorpay_payment_id TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      paid_at INTEGER,
      UNIQUE (day, code)
    );
    CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS orders_rzp ON orders(razorpay_order_id);

    CREATE TABLE IF NOT EXISTS order_items (
      order_id INTEGER NOT NULL REFERENCES orders(id),
      menu_item_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      unit_price INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  if (db.prepare('SELECT COUNT(*) AS n FROM menu_items').get().n === 0) {
    const ins = db.prepare('INSERT INTO menu_items (name, category, price) VALUES (?, ?, ?)');
    const seed = [
      ['Salted Popcorn (Regular)', 'Popcorn', 15000],
      ['Salted Popcorn (Large)', 'Popcorn', 25000],
      ['Caramel Popcorn', 'Popcorn', 28000],
      ['Pepsi', 'Drinks', 8000],
      ['Water Bottle', 'Drinks', 4000],
      ['Samosa (2 pc)', 'Snacks', 6000],
      ['Veg Puff', 'Snacks', 5000],
      ['Popcorn + Pepsi Combo', 'Combos', 22000],
    ];
    for (const s of seed) ins.run(...s);
  }
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('ordering_open', '1')").run();
  return db;
}
