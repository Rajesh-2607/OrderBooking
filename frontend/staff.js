// Shared by the kitchen, counter and admin pages: PIN login + small fetch helper.
export const $ = (id) => document.getElementById(id);

export function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) e.append(k);
  return e;
}

export const rupees = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);

export async function api(url, method = 'GET', body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { showLogin(); throw new Error('login'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}

let onLogin = () => {};
export function requireLogin(cb) {
  onLogin = cb;
  const box = el('div', { id: 'login', className: 'hidden', style: 'max-width:320px;margin:80px auto;padding:16px' },
    el('h1', { textContent: 'Staff login' }),
    el('input', { id: 'pin', type: 'password', placeholder: 'PIN', inputMode: 'numeric' }),
    el('div', { id: 'loginErr', className: 'err' }),
    el('button', { id: 'loginBtn', textContent: 'Enter', style: 'width:100%' })
  );
  document.body.prepend(box);
  const go = async () => {
    try {
      await api('/api/staff/login', 'POST', { pin: $('pin').value });
      box.classList.add('hidden');
      document.querySelector('main').classList.remove('hidden');
      onLogin();
    } catch (e) { if (e.message !== 'login') $('loginErr').textContent = e.message; }
  };
  $('loginBtn').onclick = go;
  $('pin').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  fetch('/api/staff/me').then((r) => (r.ok ? onLogin() : showLogin()));
}

function showLogin() {
  document.querySelector('main').classList.add('hidden');
  $('login').classList.remove('hidden');
}
