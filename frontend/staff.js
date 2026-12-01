// Shared by the kitchen, counter and admin pages: header, PIN login and fetch helper.
import { $, el } from '/ui.js';
export { $, el, rupees, icon } from '/ui.js';

export async function api(url, method = 'GET', body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && url !== '/api/staff/login') { showLogin(); throw new Error('login'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}

function buildHeader() {
  const links = [['/kitchen', 'Kitchen'], ['/counter', 'Counter'], ['/admin', 'Admin']].map(([href, text]) => {
    const a = el('a', { href, textContent: text });
    if (location.pathname.startsWith(href)) a.setAttribute('aria-current', 'page');
    return a;
  });
  const logout = el('button', { className: 'ghost', textContent: 'Log out', onclick: async () => {
    await fetch('/api/staff/logout', { method: 'POST' });
    location.reload();
  } });
  return el('header', { className: 'top' }, el('div', { className: 'top-in' },
    el('div', { className: 'brand' }, el('span', { className: 'logo', textContent: '🍿' }), el('div', {}, 'Scan & Order', el('small', { textContent: 'Staff' }))),
    el('nav', {}, ...links, logout)
  ));
}

let onLogin = () => {};
let started = false;

export function requireLogin(cb) {
  onLogin = cb;
  const box = el('div', { id: 'login', className: 'card login hidden' },
    el('div', { className: 'logo', textContent: '🔒' }),
    el('h2', { textContent: 'Staff login' }),
    el('p', { className: 'dim', textContent: 'Enter the staff PIN to continue.' }),
    el('input', { id: 'pin', type: 'password', placeholder: 'PIN', inputMode: 'numeric', autocomplete: 'off', ariaLabel: 'Staff PIN' }),
    el('div', { id: 'loginErr', className: 'err' }),
    el('button', { id: 'loginBtn', className: 'block', textContent: 'Log in' })
  );
  document.body.prepend(buildHeader(), box);
  const go = async () => {
    $('loginErr').textContent = '';
    try {
      await api('/api/staff/login', 'POST', { pin: $('pin').value });
      $('pin').value = '';
      unlock();
    } catch (e) { $('loginErr').textContent = e.message; }
  };
  $('loginBtn').onclick = go;
  $('pin').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  fetch('/api/staff/me').then((r) => (r.ok ? unlock() : showLogin()));
}

function unlock() {
  // Logging in again after a session expired: reload so the page starts fresh.
  if (started) return location.reload();
  started = true;
  $('login').classList.add('hidden');
  document.body.classList.remove('locked');
  onLogin();
}

function showLogin() {
  document.body.classList.add('locked');
  $('login').classList.remove('hidden');
}
