// Chat kamaráda + zachytávání psaní (rychlost, pauzy, mazání, rozepsané verze, odchody z okna).
// Dva režimy: lokálně /c/<token> (API na stejném serveru) nebo GitHub Pages <pages>#<token>
// (adresa backendu = aktuální tunel z backend.json, který server pushne při zapnutí tunelu).
const LOCAL = location.pathname.startsWith('/c/');
const token = LOCAL ? location.pathname.split('/').pop() : decodeURIComponent(location.hash.slice(1));
let BASE = '';
const api = (p) => `${BASE}/api/c/${token}/${p}`;

async function findBackend() {
  if (LOCAL) return true;
  try {
    const r = await fetch(`backend.json?t=${Date.now()}`, { cache: 'no-store' });
    const j = await r.json();
    if (!j.url) return false;
    BASE = j.url.replace(/\/+$/, '');
    return true;
  } catch { return false; }
}

function sleeping(text, retry = true, icon = '😴') {
  document.querySelector('.app').innerHTML = `<div class="start"><div><h1>${icon}</h1><p>${text}</p>${retry ? '<button id="retry">Zkusit znovu</button>' : ''}</div></div>`;
  if (retry) document.getElementById('retry').onclick = () => location.reload();
}
const $ = (id) => document.getElementById(id);
const log = $('log'), input = $('input'), sendBtn = $('sendBtn');

let seen = new Set();          // indexy zpráv, které už jsou vykreslené
let renderQueue = Promise.resolve();
let botTyping = false, revealing = false;
let lastShownAt = Date.now();  // kdy se naposled objevila zpráva od bota (pro „čas do první klávesy“)

// ------------------------------------------------------------------ telemetrie psaní

function freshT() {
  return { firstKeyAt: null, lastInputAt: null, activeMs: 0, typed: 0, deletedChars: 0, backspaces: 0, pauses: 0, longestPause: 0,
    pastes: 0, blurs: 0, hiddenMs: 0, hiddenSince: null, deleted: [], curDel: '', lastDelPos: -1, drafts: [], prev: '', pasting: false };
}
let T = freshT();

function flushDel() {
  if (T.curDel.trim().length >= 2) T.deleted.push(T.curDel);
  T.curDel = ''; T.lastDelPos = -1;
}

input.addEventListener('keydown', (e) => {
  if (e.key === 'Backspace' || e.key === 'Delete') T.backspaces++;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
input.addEventListener('paste', () => { T.pastes++; T.pasting = true; });

input.addEventListener('input', () => {
  const now = Date.now(), cur = input.value, prev = T.prev;
  if (T.firstKeyAt === null) T.firstKeyAt = now;
  if (T.lastInputAt !== null) {
    const gap = now - T.lastInputAt;
    if (gap > 2000) {
      T.pauses++; T.longestPause = Math.max(T.longestPause, gap);
      const d = prev.trim();
      if (d && T.drafts[T.drafts.length - 1] !== d) T.drafts.push(d);
    } else T.activeMs += gap;
  }
  T.lastInputAt = now;
  // rozdíl prev -> cur
  let a = 0; while (a < prev.length && a < cur.length && prev[a] === cur[a]) a++;
  let b = 0; while (b < prev.length - a && b < cur.length - a && prev[prev.length - 1 - b] === cur[cur.length - 1 - b]) b++;
  const removed = prev.slice(a, prev.length - b), added = cur.slice(a, cur.length - b);
  if (removed) {
    T.deletedChars += removed.length;
    if (T.curDel && a + removed.length === T.lastDelPos) T.curDel = removed + T.curDel;   // backspace
    else if (T.curDel && a === T.lastDelPos) T.curDel += removed;                        // delete dopředu
    else { flushDel(); T.curDel = removed; }
    T.lastDelPos = a;
    if (added) flushDel();
  } else if (added) flushDel();
  if (added && !T.pasting) T.typed += added.length;
  T.pasting = false;
  T.prev = cur;
  autosize(); sendBtn.disabled = !cur.trim();
  pingTyping();
});

function composing() { return T.firstKeyAt !== null || input.value.length > 0; }
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (composing()) { T.blurs++; T.hiddenSince = Date.now(); } }
  else if (T.hiddenSince) { T.hiddenMs += Date.now() - T.hiddenSince; T.hiddenSince = null; }
});

function finishT(text) {
  flushDel();
  const now = Date.now();
  const r = {
    reactMs: T.firstKeyAt ? Math.max(0, T.firstKeyAt - lastShownAt) : null,
    composeMs: T.firstKeyAt ? now - T.firstKeyAt : null,
    activeMs: T.activeMs,
    cpm: T.activeMs > 1500 ? Math.round(text.length / (T.activeMs / 60000)) : null,
    typedChars: T.typed, finalChars: text.length, deletedChars: T.deletedChars, backspaces: T.backspaces,
    pauses: T.pauses, longestPauseMs: T.longestPause, pastes: T.pastes, blurs: T.blurs, hiddenMs: T.hiddenMs,
    deleted: T.deleted.slice(-15), drafts: T.drafts.slice(-8),
  };
  T = freshT();
  lastShownAt = now; // další zpráva v řadě se měří od odeslání této
  return r;
}

let lastPing = 0;
function pingTyping() {
  if (Date.now() - lastPing < 2000) return;
  lastPing = Date.now();
  fetch(api('typing'), { method: 'POST', body: '{}' }).catch(() => {});
}

// ------------------------------------------------------------------ UI

function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; }
function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 120; }
function scroll(force) { if (force || atBottom()) log.scrollTop = log.scrollHeight; }

let lastRole = null;
function bubble(role, text) {
  const row = document.createElement('div');
  row.className = `row ${role === 'user' ? 'me' : 'them'}${lastRole && lastRole !== role ? ' gap' : ''}`;
  const b = document.createElement('div'); b.className = 'bubble'; b.textContent = text;
  row.appendChild(b); log.insertBefore(row, typingRow.isConnected ? typingRow : null);
  lastRole = role;
  scroll(role === 'user');
}

const typingRow = document.createElement('div');
typingRow.className = 'row them gap';
typingRow.innerHTML = '<div class="bubble dots"><i></i><i></i><i></i></div>';
function showTyping(on) {
  $('status').textContent = on ? 'píše…' : 'online';
  $('status').className = on ? 'typing' : '';
  if (on && !typingRow.isConnected) { log.appendChild(typingRow); scroll(); }
  if (!on && typingRow.isConnected) typingRow.remove();
}
const syncTyping = () => showTyping(botTyping || revealing);

function sys(text) { const d = document.createElement('div'); d.className = 'sys'; d.textContent = text; log.appendChild(d); scroll(true); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Zpráva od bota: rozdělit na bubliny podle prázdných řádků a odhalovat postupně (jako když píše). */
function addMessage(m, animate) {
  if (seen.has(m.i)) return;
  seen.add(m.i);
  if (m.role === 'user') { bubble('user', m.text); return; }
  const parts = m.text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  if (!animate) { parts.forEach((p) => bubble('bot', p)); return; }
  renderQueue = renderQueue.then(async () => {
    revealing = true; syncTyping();
    for (let k = 0; k < parts.length; k++) {
      await sleep(Math.min(3500, 500 + parts[k].length * 22) * (k === 0 ? 0.6 : 1));
      bubble('bot', parts[k]);
      if (k < parts.length - 1) await sleep(250);
    }
    revealing = false; syncTyping();
    lastShownAt = Date.now();
  });
}

async function send() {
  const text = input.value.trim();
  if (!text) return;
  const typing = finishT(text);
  input.value = ''; autosize(); sendBtn.disabled = true;
  try {
    const r = await fetch(api('send'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, typing }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    addMessage({ i: j.i, role: 'user', text }, false);
  } catch (e) {
    input.value = text; autosize(); sendBtn.disabled = false;
    sys('Zprávu se nepodařilo odeslat – zkus to znovu.');
  }
  input.focus();
}
sendBtn.addEventListener('click', send);

// Živé zprávy přes SSE; když proxy SSE zadrží (nepřijde hello do 5 s), přepnout na dotazování.
let polling = false;
function startPolling() {
  if (polling) return;
  polling = true;
  const tick = async () => {
    try {
      const st = await (await fetch(api('state'), { cache: 'no-store' })).json();
      for (const m of st.messages) addMessage(m, m.role === 'bot');
      botTyping = st.botTyping; syncTyping();
    } catch { await findBackend(); }
    setTimeout(tick, document.hidden ? 6000 : 2000);
  };
  tick();
}

function connect() {
  if (polling) return;
  const es = new EventSource(api('events'));
  let gotHello = false;
  setTimeout(() => { if (!gotHello) { es.close(); startPolling(); } }, 5000);
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.kind === 'hello') { gotHello = true; botTyping = ev.botTyping; syncTyping(); }
    else if (ev.kind === 'typing') { botTyping = ev.on; syncTyping(); }
    else if (ev.kind === 'msg') addMessage(ev.msg, ev.msg.role === 'bot');
    else if (ev.kind === 'error') sys(ev.text);
  };
  es.onerror = () => { es.close(); setTimeout(async () => { await resync(); connect(); }, 3000); };
}

async function resync() {
  try {
    const st = await (await fetch(api('state'))).json();
    for (const m of st.messages) addMessage(m, false);
  } catch { await findBackend(); /* tunel mohl dostat novou adresu */ }
}

async function boot() {
  if (!token) { sleeping('Tenhle odkaz je neúplný – zkopíruj ho celý i s částí za #.', false, '🔗'); return; }
  if (!(await findBackend())) { sleeping('Teď tu nikdo není. Zkus to později.'); return; }
  let r;
  try { r = await fetch(api('state')); } catch { sleeping('Teď tu nikdo není. Zkus to později.'); return; }
  if (!r.ok) { (r.status === 404 ? sleeping('Tenhle odkaz neplatí. Řekni si o nový.', false, '🔗') : sleeping('Něco se pokazilo, zkus to za chvíli.')); return; }
  const st = await r.json();
  $('persona').textContent = st.persona; $('av').textContent = st.persona.trim()[0]?.toUpperCase() || '?';
  document.title = st.persona;
  const open = () => { $('start').hidden = true; log.hidden = false; $('composer').hidden = false; input.focus(); };
  if (!st.started) {
    $('start').hidden = false; $('hello').textContent = `Ahoj, ${st.name} 👋`; $('notice').hidden = !st.notice;
    $('go').onclick = async () => { open(); connect(); await fetch(api('start'), { method: 'POST', body: '{}' }); };
    return;
  }
  open();
  for (const m of st.messages) addMessage(m, false);
  botTyping = st.botTyping; syncTyping(); scroll(true);
  lastShownAt = Date.now();
  connect();
}
boot();
