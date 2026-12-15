/**
 * The page's only scripts (RFC 0031 §7): the color scheme toggle, search and the status filter, the version and
 * environment switchers, the credentials dialog and "Try it". Everything else is server-rendered HTML, so the page
 * reads the same without them. Credentials stay in this tab's `sessionStorage` (one key per page) and go only into
 * the "Try it" request, to the environment chosen. A response is shown as text, never as HTML.
 */

/** Before the first paint (in `<head>`): the stored color scheme, so the page doesn't flash the other one. */
export const SCHEME_SCRIPT =
  "try{var s=localStorage.getItem('fq-scheme');if(s)document.querySelector('meta[name=color-scheme]').content=s}catch(e){}"

/** Written readable; sent with its indentation removed (each statement ends with `;`, so lines stay apart). */
const SOURCE = `(() => {
  const d = document;
  const $ = (s, r) => (r || d).querySelector(s);
  const $$ = (s, r) => [...(r || d).querySelectorAll(s)];
  const key = (k) => 'fq:' + location.pathname + ':' + k;
  const get = (k) => { try { return JSON.parse(sessionStorage.getItem(key(k)) || 'null'); } catch (e) { return null; } };
  const set = (k, v) => { try { v === null ? sessionStorage.removeItem(key(k)) : sessionStorage.setItem(key(k), JSON.stringify(v)); } catch (e) {} };
  const menu = $('.fq-menu');
  const narrow = matchMedia('(max-width: 60rem)');
  const el = (tag, cls, text) => { const n = d.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  const meta = $('meta[name=color-scheme]');
  const theme = $('#fq-theme');
  if (theme && meta) {
    theme.hidden = false;
    theme.onclick = () => {
      const sys = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      const next = (meta.content === 'light dark' ? sys : meta.content) === 'dark' ? 'light' : 'dark';
      try { next === sys ? localStorage.removeItem('fq-scheme') : localStorage.setItem('fq-scheme', next); } catch (e) {}
      meta.content = next === sys ? 'light dark' : next;
    };
    addEventListener('storage', (e) => { if (e.key === 'fq-scheme') meta.content = e.newValue || 'light dark'; });
  }

  const q = $('#fq-q');
  const ver = $('#fq-ver');
  const boxes = $$('#fq-status input');
  const count = $('#fq-count');
  const items = $$('[data-search]');
  const nav = new Map($$('.fq-nav a[href^="#"]').map((a) => [a.getAttribute('href').slice(1), a.parentElement]));
  const apply = () => {
    const words = q ? q.value.toLowerCase().split(/\\s+/).filter(Boolean) : [];
    const v = ver ? ver.value : '';
    const on = boxes.filter((b) => b.checked).map((b) => b.value);
    let n = 0;
    for (const it of items) {
      const s = it.dataset;
      const show = words.every((w) => s.search.includes(w)) && (!v || !s.version || s.version === v) && (!boxes.length || !s.status || on.includes(s.status));
      it.hidden = !show;
      if (show) n++;
      const li = nav.get(it.id);
      if (li) li.hidden = !show;
    }
    for (const g of $$('.fq-group').reverse()) g.hidden = !$('.fq-op:not([hidden])', g);
    for (const g of $$('.fq-nav details').reverse()) g.parentElement.hidden = !$('li:not([hidden]) > a', g);
    if (count) count.textContent = words.length || on.length < boxes.length ? n + (n === 1 ? ' result' : ' results') : '';
  };
  const pick = () => {
    if (!ver) return;
    const id = decodeURIComponent(location.hash.slice(1));
    const at = id && d.getElementById(id);
    const owner = at && at.closest('[data-version]');
    const saved = get('ver');
    if (owner) ver.value = owner.dataset.version;
    else if (saved !== null && [...ver.options].some((o) => o.value === saved)) ver.value = saved;
  };
  pick();
  if (q) {
    q.addEventListener('input', apply);
    q.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { q.value = ''; apply(); }
      if (e.key !== 'Enter') return;
      const hit = items.find((it) => !it.hidden);
      if (!hit) return;
      e.preventDefault();
      history.replaceState(null, '', '#' + hit.id);
      if (!hit.hasAttribute('tabindex')) hit.tabIndex = -1;
      if (menu && narrow.matches) menu.open = false;
      hit.focus();
      hit.scrollIntoView({ block: 'start' });
    });
    addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(d.activeElement && d.activeElement.tagName);
      if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) { e.preventDefault(); q.focus(); }
    });
  }
  for (const b of boxes) b.addEventListener('change', apply);
  if (ver) ver.addEventListener('change', () => { set('ver', ver.value); apply(); });
  addEventListener('hashchange', () => { pick(); apply(); });
  apply();

  const env = $('#fq-env');
  const first = d.body.dataset.base || '';
  const base = () => { const b = env ? env.value : first; try { return new URL(b || '/', location.href).href.replace(/\\/$/, ''); } catch (e) { return b; } };
  const showBase = () => { const b = base(); for (const s of $$('.fq-base')) s.textContent = b; };
  if (env) {
    const saved = get('env');
    if (saved !== null && [...env.options].some((o) => o.value === saved)) env.value = saved;
    env.addEventListener('change', () => { set('env', env.value); showBase(); });
  }
  showBase();

  const dlg = $('#fq-auth');
  const opener = $('#fq-auth-open');
  const schemes = dlg ? JSON.parse(dlg.dataset.schemes || '{}') : {};
  let creds = get('auth') || {};
  const fields = dlg ? $$('input[name]', dlg) : [];
  const mark = () => { const n = Object.keys(creds).length; if (opener) opener.textContent = n ? 'Credentials (' + n + ')' : 'Credentials'; };
  if (dlg && opener) {
    opener.hidden = false;
    mark();
    opener.addEventListener('click', () => { for (const i of fields) i.value = creds[i.name] || ''; dlg.returnValue = ''; dlg.showModal(); });
    // On the submit, not on 'close': that comes a task later, and the count must show once Save is pressed.
    // Save, or Enter in a field; Close submits too, and keeps nothing.
    $('form', dlg).addEventListener('submit', (e) => {
      if (e.submitter && e.submitter.value !== 'save') return;
      creds = {};
      for (const i of fields) if (i.value) creds[i.name] = i.value;
      set('auth', creds);
      mark();
    });
    $('.fq-clear', dlg).addEventListener('click', () => { creds = {}; set('auth', null); for (const i of fields) i.value = ''; mark(); });
  }
  const basic = (s) => s.type === 'http' && String(s.scheme).toLowerCase() === 'basic';
  const has = (n) => {
    const s = schemes[n];
    if (!s) return false;
    if (s.type === 'mutualTLS' || (s.type === 'apiKey' && s.in === 'cookie')) return true;
    return basic(s) ? creds[n + '.user'] !== undefined : !!creds[n];
  };
  const b64 = (t) => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
  const authorize = (f, h, u) => {
    const reqs = JSON.parse(f.dataset.security || '[]');
    const req = reqs.find((r) => r.every(has));
    if (!req) return reqs.length ? reqs.map((r) => r.join(' + ')).join(' or ') : '';
    for (const n of req) {
      const s = schemes[n];
      const v = creds[n];
      if (s.type === 'apiKey' && s.in === 'query') u.set(s.name, v);
      else if (s.type === 'apiKey' && s.in === 'header') h.set(s.name, v);
      else if (basic(s)) h.set('authorization', 'Basic ' + b64((creds[n + '.user'] || '') + ':' + (creds[n + '.pass'] || '')));
      else if (s.type === 'http') h.set('authorization', String(s.scheme).charAt(0).toUpperCase() + String(s.scheme).slice(1) + ' ' + v);
      else if (s.type === 'oauth2' || s.type === 'openIdConnect') h.set('authorization', 'Bearer ' + v);
    }
    return '';
  };

  const send = async (f) => {
    const out = $('.fq-out', f);
    let path = f.dataset.path;
    const u = new URLSearchParams();
    const h = new Headers();
    for (const i of $$('[name]', f)) {
      const v = i.value;
      const at = i.name.indexOf(':');
      if (!v || at < 0) continue;
      const where = i.name.slice(0, at);
      const n = i.name.slice(at + 1);
      if (where === 'path') path = path.split('{' + n + '}').join(encodeURIComponent(v));
      else if (where === 'query') for (const x of i.hasAttribute('data-array') ? v.split(',') : [v]) u.append(n, x.trim());
      else if (where === 'header') h.set(n, v);
    }
    for (const line of ($('[name=headers]', f).value || '').split('\\n')) {
      const at = line.indexOf(':');
      if (at > 0) h.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
    }
    const missing = authorize(f, h, u);
    const method = f.dataset.method;
    const init = { method, headers: h };
    const body = $('[name=body]', f);
    if (body && body.value.trim() && method !== 'GET' && method !== 'HEAD') {
      h.set('content-type', f.dataset.content || 'application/json');
      init.body = body.value;
    }
    const url = new URL(base() + path);
    u.forEach((v, k) => url.searchParams.append(k, v));
    out.replaceChildren(el('p', 'fq-note', 'Sending ' + method + ' ' + url.href + ' …'));
    const t0 = performance.now();
    try {
      const r = await fetch(url, init);
      const text = await r.text();
      const ms = Math.round(performance.now() - t0);
      const size = new Blob([text]).size;
      let shown = text;
      try { shown = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
      const head = el('p', 'fq-st');
      head.append(el('strong', 'fq-code fq-c' + String(r.status)[0], (r.status + ' ' + r.statusText).trim()), ' · ' + ms + ' ms · ' + size + (size === 1 ? ' byte' : ' bytes'));
      const hs = el('details', 'fq-rh');
      hs.append(el('summary', '', 'Headers'), el('pre', '', [...r.headers].map(([k, v]) => k + ': ' + v).join('\\n')));
      const pre = el('pre');
      pre.append(el('code', '', shown));
      out.replaceChildren(head, el('p', 'fq-note', method + ' ' + url.href), hs, pre);
    } catch (err) {
      out.replaceChildren(el('p', 'fq-err', 'The request failed: ' + (err && err.message ? err.message : err) + '. A server on another origin must allow this page (CORS).'));
    }
    if (missing) out.prepend(el('p', 'fq-note', 'Sent without credentials: set ' + missing + ' under Credentials.'));
  };
  for (const f of $$('.fq-tryf')) {
    const ta = $('textarea[name=body]', f);
    for (const i of $$('[data-kind]', f))
      i.addEventListener('input', () => {
        let o;
        try { o = JSON.parse(ta.value || '{}'); } catch (e) { return; }
        if (!o || typeof o !== 'object' || Array.isArray(o)) return;
        const k = i.name.slice(6);
        const kind = i.dataset.kind;
        if (i.value === '') delete o[k];
        else o[k] = kind === 'number' ? Number(i.value) : kind === 'boolean' ? i.value === 'true' : i.value;
        ta.value = JSON.stringify(o, null, 2);
      });
    f.addEventListener('submit', (e) => { e.preventDefault(); send(f); });
  }

  for (const b of $$('.fq-copy')) {
    b.hidden = false;
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('pre', b.parentElement).textContent); b.textContent = 'Copied'; } catch (e) { b.textContent = 'Select and copy'; }
      setTimeout(() => { b.textContent = 'Copy'; }, 1500);
    });
  }

  const rtf = new Intl.RelativeTimeFormat(d.documentElement.lang || 'en', { numeric: 'auto' });
  for (const t of $$('time.fq-when')) {
    const ms = Date.parse(t.getAttribute('datetime')) - Date.now();
    const days = Math.round(ms / 864e5);
    const a = Math.abs(days);
    t.after(' (' + (a < 45 ? rtf.format(days, 'day') : a < 540 ? rtf.format(Math.round(days / 30.44), 'month') : rtf.format(Math.round(days / 365.25), 'year')) + ')');
    const banner = t.closest('.fq-banner');
    if (ms < 0 && banner) banner.classList.add('fq-past');
  }

  if (menu) {
    menu.open = !narrow.matches;
    narrow.addEventListener('change', () => { menu.open = !narrow.matches; });
    for (const a of $$('.fq-nav a')) a.addEventListener('click', () => { if (narrow.matches) menu.open = false; });
  }
})();`

/** The page script, its indentation removed. */
export const PAGE_SCRIPT = SOURCE.replace(/^\s+/gm, '')
