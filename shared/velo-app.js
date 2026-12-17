/* ==============================================================================================
   Velo 4.0.0 polish.  shared/prepare-web.mjs pastes this at the END of app.js (module scope), so it can use
   chats, state, byId, renderThread ...   Functions called by the small patches prepare-web.mjs makes in app.js
   are named velo4*.  Everything here is wrapped so a mistake can never stop the app from starting.
   ============================================================================================== */

/* ---- 1. Sending -------------------------------------------------------------------------------------------
   Nothing extra here any more: Firestore itself shows a sent message at once from its local copy (clock tick
   until the server has it, see tickState), and the push to the other person is asked for by pushAfterAdd.    */

/* ---- 2. Opening a chat lands on the last message ----------------------------------------------------------- */
function velo4StickBottom() {
  try {
    const body = byId('threadBody');
    if (!body) return;
    let touched = false;
    const go = () => { if (!touched) body.scrollTop = body.scrollHeight; };
    const stop = () => { touched = true; };
    body.addEventListener('touchstart', stop, { once: true, passive: true });
    body.addEventListener('wheel', stop, { once: true, passive: true });
    go(); requestAnimationFrame(go);
    [60, 180, 420, 800].forEach((ms) => setTimeout(go, ms));
    const onLoad = () => go();                                        // pictures that finish loading push the end down
    body.addEventListener('load', onLoad, true);
    setTimeout(() => body.removeEventListener('load', onLoad, true), 2600);
  } catch (e) { /* ignore */ }
}

/* ---- 3. Typing stays light: no Firestore write per key, one layout pass per frame ---------------------------- */
try {
  const origTyping = setTypingState;
  let tSent = 0, tChat = '', tVal = false;
  setTypingState = function (chatId, isTyping) {
    const now = Date.now();
    if (isTyping && tVal && tChat === chatId && now - tSent < 4000) return;   // they already know (refreshed every 4 s)
    if (!isTyping && !(tVal && tChat === chatId)) return;                      // nothing to clear
    tSent = now; tChat = chatId; tVal = !!isTyping;
    origTyping(chatId, isTyping);
  };
  const origAuto = autosizeComposer;
  let autoRaf = 0;
  autosizeComposer = function () {
    if (autoRaf) return;
    autoRaf = requestAnimationFrame(() => { autoRaf = 0; origAuto(); });
  };
  const ICON_SEND = '<path d="m22 2-11 11M22 2l-7 20-4-9-9-4Z"/>';
  const ICON_MIC = '<path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z"/><path d="M19 11a7 7 0 0 1-14 0M12 18v3"/>';
  updateSendButton = function () {
    autosizeComposer();
    const hasText = byId('msgInput').value.trim().length > 0, btn = byId('sendMsgBtn');
    const v = hasText ? '1' : '0';
    if (btn.dataset.v4 === v) return;                                         // only touch the icon when it really changes
    btn.dataset.v4 = v;
    btn.classList.toggle('mic-btn', !hasText);
    byId('sendBtnIcon').innerHTML = hasText ? ICON_SEND : ICON_MIC;
  };
} catch (e) { console.warn('velo4 typing', e); }

/* ---- 4. Pinned / archived chats are remembered on this phone -------------------------------------------------- */
function velo4PrefKey(k) { return 'velo:' + k + ':' + (state.me ? state.me.uid : ''); }
function velo4PrefGet(k) { try { return new Set(JSON.parse(localStorage.getItem(velo4PrefKey(k)) || '[]')); } catch (e) { return new Set(); } }
function velo4PrefSave(k, id, on) {
  try { const s = velo4PrefGet(k); if (on) s.add(id); else s.delete(id); localStorage.setItem(velo4PrefKey(k), JSON.stringify([...s])); } catch (e) { /* ignore */ }
}
function velo4ApplyPrefs() {
  if (!state.me) return;
  const pins = velo4PrefGet('pins'), arch = velo4PrefGet('arch');
  Object.values(chats).forEach((c) => {
    if (c._v4p) return;
    c._v4p = 1;
    if (pins.has(c.id)) c.pinned = true;
    if (arch.has(c.id)) c.archived = true;
  });
}

/* ---- 5. Select several chats / messages ---------------------------------------------------------------------- */
const velSel = { mode: '', ids: new Set(), chatId: '' };
const VI = {
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  all: '<path d="m3 7 2 2 4-4"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8M13 12h8M13 18h8"/>',
  pin: '<path d="M12 17v5M8 3h8l-1 6 3 3v2H6v-2l3-3-1-6Z"/>',
  mute: '<path d="M8.7 3A6 6 0 0 1 18 8c0 3 .6 5.2 1.3 6.5"/><path d="M17 17H3s3-2 3-9c0-.9.2-1.7.5-2.4"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/><path d="m2 2 20 20"/>',
  arch: '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
  del: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.3-6.2 3.3L7 14.2 2 9.3l6.9-1Z"/>',
  fwd: '<path d="m15 4 6 6-6 6"/><path d="M21 10H9a6 6 0 0 0-6 6v3"/>',
  reply: '<path d="m9 14-5-5 5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v3"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9"/>',
};
const viSvg = (k) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + VI[k] + '</svg>';
let velSelBar = null;
function velSelBarEl() {
  if (velSelBar && velSelBar.isConnected) return velSelBar;
  velSelBar = document.createElement('div');
  velSelBar.id = 'velSelBar';
  velSelBar.className = 'vsel-bar hidden';
  velSelBar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-s]');
    if (b && !b.disabled) velSelAct(b.dataset.s);
  });
  (byId('appShell') || document.body).appendChild(velSelBar);
  return velSelBar;
}
function velSelMarks() {
  document.documentElement.classList.toggle('vsel-on', !!velSel.mode);
  if (velSel.mode === 'chats') $$('.chat-row[data-chat]').forEach((r) => r.classList.toggle('vsel', velSel.ids.has(r.dataset.chat)));
  else if (velSel.mode === 'msgs') $$('#threadBody .bubble-row[data-msg]').forEach((r) => r.classList.toggle('vsel', velSel.ids.has(r.dataset.msg)));
  else $$('.vsel').forEach((r) => r.classList.remove('vsel'));
}
function velSelPaint() {
  const bar = velSelBarEl(), n = velSel.ids.size;
  if (!velSel.mode || !n) { velSelExit(); return; }
  const btn = (k, icon, label, cls = '', dis = false) => '<button type="button" class="act ' + cls + '" data-s="' + k + '" aria-label="' + label + '"' + (dis ? ' disabled' : '') + '>' + viSvg(icon) + '</button>';
  let acts = '';
  if (velSel.mode === 'chats') {
    const sel = [...velSel.ids].map((id) => chats[id]).filter(Boolean);
    const allArch = sel.length && sel.every((c) => c.archived);
    acts = btn('all', 'all', 'Select all') + btn('pin', 'pin', 'Pin') + btn('mute', 'mute', 'Mute') + btn('arch', 'arch', allArch ? 'Unarchive' : 'Archive') + btn('del', 'del', 'Delete', 'danger');
  } else {
    acts = (n === 1 && byId('actReply') ? btn('reply', 'reply', 'Reply') : '') + btn('copy', 'copy', 'Copy') + btn('star', 'star', 'Star') + btn('fwd', 'fwd', 'Forward') + btn('del', 'del', 'Delete', 'danger');
  }
  bar.innerHTML = '<button type="button" data-s="x" aria-label="Cancel">' + viSvg('x') + '</button><div class="vsel-n">' + n + ' selected</div>' + acts;
  bar.classList.remove('hidden');
  velSelMarks();
}
function velSelExit() {
  velSel.mode = ''; velSel.ids.clear(); velSel.chatId = '';
  if (velSelBar) velSelBar.classList.add('hidden');
  velSelMarks();
}
function velSelStart(mode, id, chatId) {
  if (velSel.mode && velSel.mode !== mode) velSelExit();
  velSel.mode = mode; velSel.chatId = chatId || '';
  velSel.ids.add(id);
  try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) { /* ignore */ }
  velSelPaint();
}
function velSelToggle(id) {
  if (velSel.ids.has(id)) velSel.ids.delete(id); else velSel.ids.add(id);
  velSelPaint();
}
window.veloSelBack = function () { if (!velSel.mode) return false; velSelExit(); return true; };

function velSelAct(k) {
  if (k === 'x') { velSelExit(); return; }
  if (velSel.mode === 'chats') return velSelChatAct(k);
  return velSelMsgAct(k);
}
function velSelChatAct(k) {
  const ids = [...velSel.ids].filter((id) => chats[id]);
  if (!ids.length) { velSelExit(); return; }
  const refresh = () => { renderChatList(byId('chatSearch') ? byId('chatSearch').value : ''); renderArchivedList(); };
  if (k === 'all') {
    $$('#screen-main .chat-row[data-chat], #screen-archived .chat-row[data-chat]').forEach((r) => velSel.ids.add(r.dataset.chat));
    velSelPaint(); return;
  }
  if (k === 'pin') {
    const on = !ids.every((id) => chats[id].pinned);
    ids.forEach((id) => { chats[id].pinned = on; velo4PrefSave('pins', id, on); });
    velSelExit(); refresh(); toast(on ? (ids.length > 1 ? ids.length + ' chats pinned' : 'Chat pinned') : (ids.length > 1 ? ids.length + ' chats unpinned' : 'Chat unpinned'));
  } else if (k === 'mute') {
    const on = !ids.every((id) => chats[id].muted);
    ids.forEach((id) => { chats[id].muted = on; try { syncMuted(chats[id]); } catch (e) { /* ignore */ } });
    velSelExit(); refresh(); toast(on ? 'Notifications muted' : 'Notifications unmuted');
  } else if (k === 'arch') {
    const on = !ids.every((id) => chats[id].archived);
    ids.forEach((id) => { chats[id].archived = on; velo4PrefSave('arch', id, on); });
    velSelExit(); refresh(); toast(on ? (ids.length > 1 ? ids.length + ' chats archived' : 'Chat archived') : (ids.length > 1 ? ids.length + ' chats unarchived' : 'Chat unarchived'));
  } else if (k === 'del') {
    const one = ids.length === 1;
    confirmAction(one ? 'Delete this chat?' : 'Delete ' + ids.length + ' chats?',
      one ? 'This deletes your conversation with ' + chatDisplayName(chats[ids[0]]) + '. This can\'t be undone.' : 'This deletes these ' + ids.length + ' conversations. This can\'t be undone.',
      async () => {
        let failed = 0;
        for (const id of ids) {
          try { try { markNoteDismissed(chats[id]); } catch (e) { /* ignore */ } await deleteDoc(doc(db, 'chats', id)); delete chats[id]; if (state.currentChatId === id) state.currentChatId = null; }
          catch (err) { console.error(err); failed++; }
        }
        velSelExit(); refresh();
        toast(failed ? 'Could not delete ' + failed + ' — check your connection.' : (one ? 'Chat deleted' : ids.length + ' chats deleted'));
      });
  }
}
function velSelMsgs() {
  const chat = chats[velSel.chatId];
  if (!chat) return [];
  return (chat.messages || []).filter((m) => velSel.ids.has(m.id)).sort((a, b) => a.ts - b.ts);
}
function velSelMsgAct(k) {
  const chatId = velSel.chatId, msgs = velSelMsgs();
  if (!msgs.length) { velSelExit(); return; }
  if (k === 'copy') {
    const txt = msgs.map((m) => m.text || '').filter(Boolean).join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).catch(() => {});
    velSelExit(); toast(msgs.length > 1 ? 'Copied ' + msgs.length + ' messages' : 'Copied');
  } else if (k === 'star') {
    const on = !msgs.every((m) => m.starred);
    msgs.forEach((m) => { m.starred = on; });
    velSelExit(); renderThread(); toast(on ? 'Added to Starred Messages' : 'Removed from Starred Messages');
  } else if (k === 'fwd') {
    const txt = msgs.map((m) => m.text || '').filter(Boolean).join('\n');
    if (!txt) { toast('Only text messages can be forwarded'); return; }
    state.forwardMessage = Object.assign({}, msgs[0], { text: txt });
    velSelExit(); openNewChatModal('forward');
  } else if (k === 'reply') {
    state.longPressMsg = { chatId, msgId: msgs[0].id };
    velSelExit();
    if (byId('actReply')) byId('actReply').click();
  } else if (k === 'del') {
    const n = msgs.length, ids = msgs.map((m) => m.id);
    confirmAction(n === 1 ? 'Delete message?' : 'Delete ' + n + ' messages?', n === 1 ? 'This removes it for everyone in the chat.' : 'This removes them for everyone in the chat.', async () => {
      let failed = 0;
      for (const id of ids) {
        try { await deleteDoc(doc(db, 'chats', chatId, 'messages', id)); } catch (err) { console.error(err); failed++; }
      }
      if (failed) toast('Could not delete ' + failed + ' — check your connection.');
    });
    velSelExit();
  }
}
try {
  /* chat rows: long-press selects (replaces the single-chat sheet), tap toggles while selecting */
  openChatActionSheet = function (chatId) {
    if (!chats[chatId]) return;
    if (velSel.mode === 'chats') velSelToggle(chatId); else velSelStart('chats', chatId);
  };
  const origRowTap = chatRowTap;
  chatRowTap = function (e, chatId) { if (velSel.mode === 'chats') velSelToggle(chatId); else origRowTap(e, chatId); };
  /* message bubbles: long-press opens the reaction bar (which now has a "select" button); while selecting a long-press / tap toggles */
  const origReact = openReactPop;
  openReactPop = function (chatId, msgId) {
    if (velSel.mode === 'msgs') { velSelToggle(msgId); return; }
    origReact(chatId, msgId);
  };
  const origPaint = paintReactPop;
  paintReactPop = function () {
    origPaint();
    try {
      const bar = byId('rxpPop').querySelector('.rxp-bar');
      if (bar && !bar.querySelector('[data-rx="select"]')) {
        bar.insertAdjacentHTML('beforeend', '<button type="button" class="rxp-dots" data-rx="select" aria-label="Select messages">' + viSvg('check') + '</button>');
        positionReactPop();
      }
    } catch (e) { /* ignore */ }
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('#rxpPop [data-rx="select"]');
    if (!b) return;
    e.stopPropagation(); e.preventDefault();
    const cid = rxp.chatId, mid = rxp.msgId;
    closeReactPop();
    velSelStart('msgs', mid, cid);
  }, true);
  let pdAt = 0;
  document.addEventListener('pointerdown', () => { pdAt = Date.now(); }, true);
  document.addEventListener('click', (e) => {            // tapping a bubble while selecting toggles it (no links / pictures open)
    if (velSel.mode !== 'msgs') return;
    const row = e.target.closest && e.target.closest('#threadBody .bubble-row[data-msg]');
    if (!row) return;
    e.stopPropagation(); e.preventDefault();
    if (Date.now() - pdAt > 400) return;                  // the long-press already toggled this one
    velSelToggle(row.dataset.msg);
  }, true);
  /* keep the ticks / highlights after every redraw, and leave selection when the person leaves that screen */
  const wrap = (name, fn) => fn;
  const oList = renderChatList;
  renderChatList = function () { velo4ApplyPrefs(); const r = oList.apply(this, arguments); velSelMarks(); return r; };
  const oArch = renderArchivedList;
  renderArchivedList = function () { velo4ApplyPrefs(); const r = oArch.apply(this, arguments); velSelMarks(); return r; };
  const oThread = renderThread;
  renderThread = function () { const r = oThread.apply(this, arguments); if (velSel.mode === 'msgs') velSelMarks(); return r; };
  const oShow = showScreen;
  showScreen = function (id) {
    if (velSel.mode === 'chats' && id !== 'screen-main' && id !== 'screen-archived') velSelExit();
    if (velSel.mode === 'msgs' && id !== 'screen-chat') velSelExit();
    return oShow.apply(this, arguments);
  };
} catch (e) { console.warn('velo4 select', e); }

/* ---- 6. Theme change: glowing bubble reveal (velo-glass.js) -------------------------------------------------- */
try {
  const origTheme = setTheme;
  setTheme = function (mode) { if (window.veloThemeSwitch) window.veloThemeSwitch(() => origTheme(mode)); else origTheme(mode); };
} catch (e) { console.warn('velo4 theme', e); }

/* ---- 7. KS Velo (profile footer): asks first, then opens the KS site --------------------------------------- */
try {
  const ks = byId('footKS');
  if (ks) {
    const go = () => openExternalLink('https://ksvelo.vercel.app', 'Open KS Velo?', 'Velo wants to open https://ksvelo.vercel.app in your browser. Do you want to open it?');
    ks.addEventListener('click', go);
    ks.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  }
} catch (e) { console.warn('velo4 ks', e); }

/* ==============================================================================================
   Velo 4.1.0 — fast chats + stay signed in.   (functions called by prepare-web patches are named velo4*)
   ============================================================================================== */

/* ---- 8. Fast time labels (the old ones built a new Intl formatter for every single message) ----------------- */
try {
  const tf = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
  const mdf = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
  const wdf = new Intl.DateTimeFormat([], { weekday: 'short', day: 'numeric', month: 'short' });
  const wdyf = new Intl.DateTimeFormat([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const minuteText = new Map();
  const fmtTime = (ts) => {
    const t = Number(ts);
    if (!isFinite(t)) return '';
    const mn = Math.floor(t / 60000);
    let s = minuteText.get(mn);
    if (s === undefined) {
      if (minuteText.size > 600) minuteText.clear();
      s = tf.format(t); minuteText.set(mn, s);
    }
    return s;
  };
  let dc = { until: 0, t0: 0, y0: 0, year: 0 };
  const dayBounds = () => {
    const n = Date.now();
    if (n >= dc.until || n < dc.t0) {
      const d = new Date(); d.setHours(0, 0, 0, 0);
      const t0 = d.getTime(), year = d.getFullYear();
      const e = new Date(t0); e.setDate(e.getDate() + 1);
      const y = new Date(t0); y.setDate(y.getDate() - 1);
      dc = { until: e.getTime(), t0, y0: y.getTime(), year };
    }
    return dc;
  };
  bubbleTime = function (ts) { return fmtTime(ts); };
  timeLabel = function (ts) {
    const t = Number(ts);
    if (!isFinite(t)) return '';
    const b = dayBounds();
    if (t >= b.t0 && t < b.until) return fmtTime(t);
    if (t >= b.y0 && t < b.t0) return 'Yesterday';
    return mdf.format(t);
  };
  const dayText = new Map();
  dayLabel = function (ts) {
    const t = Number(ts);
    if (!isFinite(t)) return '';
    const b = dayBounds();
    if (t >= b.t0 && t < b.until) return 'Today';
    if (t >= b.y0 && t < b.t0) return 'Yesterday';
    const d = new Date(t); d.setHours(0, 0, 0, 0);
    const k = d.getTime() + '|' + b.year;
    let s = dayText.get(k);
    if (s === undefined) {
      if (dayText.size > 400) dayText.clear();
      s = (d.getFullYear() === b.year ? wdf : wdyf).format(d); dayText.set(k, s);
    }
    return s;
  };
} catch (e) { console.warn('velo4 time', e); }

/* ---- 9. Long chats stay light: only the newest messages are drawn, older ones load as you scroll up ------------- */
const V4W = 100;                                     // messages drawn at first (and added each time you reach the top)
const v4win = {};                                    // chat id -> how many messages (from the newest) are drawn
const v4len = {};                                    // chat id -> message count at the last draw
function velo4ResetWin(id) { v4win[id] = V4W; delete v4len[id]; }
function velo4Win(id) { return v4win[id] || (v4win[id] = V4W); }
try {
  threadBodyHTML = function (chat) {
    const anim = state.impAnim && Date.now() < state.impAnim.until ? state.impAnim.ids : null;
    const all = chat.messages, total = all.length;
    let win = velo4Win(chat.id);
    const prev = v4len[chat.id];
    if (prev != null && total > prev && win < total && !isNearBottom()) win += total - prev;   // reading older messages: nothing slides away at the top
    v4len[chat.id] = total;
    win = Math.min(win, Math.max(V4W, total));
    v4win[chat.id] = win;
    const start = Math.max(0, total - win);
    let lastDay = '', out = '', n = 0, prevFrom = null;
    const seen = state.renderedIds[chat.id] || (state.renderedIds[chat.id] = new Set());
    const firstRender = seen.size === 0;
    if (start > 0) out += '<div class="v4-earlier-row" id="v4EarlierRow"><button type="button" class="v4-earlier" id="v4Earlier">Show earlier messages</button></div>';
    for (let i = start; i < total; i++) {
      const m = all[i];
      if (!m.system && isBlocked(m.from)) continue;
      const day = new Date(m.ts).toDateString();
      if (day !== lastDay) { lastDay = day; prevFrom = null; out += '<div class="day-sep">' + dayLabel(m.ts) + '</div>'; }
      m._i = (anim && anim.has(m.id)) ? n++ : null;
      m._fresh = !firstRender && !seen.has(m.id) && !m.system;
      m._first = !m.system && m.from !== prevFrom;
      prevFrom = m.system ? null : m.from;
      seen.add(m.id);
      out += bubbleRowHTML(m);
    }
    return out;
  };
  function velo4More(by) {
    const id = state.currentChatId, chat = chats[id], body = byId('threadBody');
    if (!chat || !body) return false;
    const total = chat.messages.length, win = velo4Win(id);
    if (win >= total) return false;
    const oldStart = total - win, nw = Math.min(total, win + (by || V4W)), newStart = total - nw;
    const seen = state.renderedIds[id] || (state.renderedIds[id] = new Set());
    for (let i = newStart; i < oldStart; i++) seen.add(chat.messages[i].id);      // older messages appear quietly, no "new message" animation
    v4win[id] = nw;
    const h0 = body.scrollHeight, t0 = body.scrollTop;
    renderThread();
    body.scrollTop = t0 + (body.scrollHeight - h0);                                  // keep the same message under your finger
    return true;
  }
  window.velo4Reveal = function (msgId) {
    const cid = state.currentChatId, c = chats[cid];
    if (!c) return;
    const idx = c.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    const total = c.messages.length, win = velo4Win(cid), need = total - idx + 20;
    if (need <= win) return;
    const seen = state.renderedIds[cid] || (state.renderedIds[cid] = new Set());
    for (let i = Math.max(0, total - need); i < total - win; i++) seen.add(c.messages[i].id);
    v4win[cid] = Math.min(total, need);
    renderThread();
  };
  const oJump = jumpToMessage;
  jumpToMessage = function (id) { try { window.velo4Reveal(id); } catch (e) { /* ignore */ } return oJump.apply(this, arguments); };
  const oGoto = gotoSearchMatch;
  gotoSearchMatch = function () {
    try { if (csearch.ids.length && csearch.idx >= 0) window.velo4Reveal(csearch.ids[csearch.idx]); } catch (e) { /* ignore */ }
    return oGoto.apply(this, arguments);
  };
  const tb = byId('threadBody');
  let moreBusy = false;
  tb.addEventListener('scroll', () => {
    if (moreBusy || tb.scrollTop > 200) return;
    const id = state.currentChatId, c = chats[id];
    if (!c || velo4Win(id) >= c.messages.length) return;
    moreBusy = true;
    requestAnimationFrame(() => { try { velo4More(V4W); } catch (e) { console.warn(e); } setTimeout(() => { moreBusy = false; }, 140); });
  }, { passive: true });
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('#v4Earlier');
    if (b) { e.preventDefault(); velo4More(V4W); }
  });
} catch (e) { console.warn('velo4 window', e); }

/* many snapshots in one frame (messages + ticks + typing) draw the thread once */
let v4rsForce = false, v4rsT = 0, v4rsR = 0;
function veloRenderSoon(force) {
  if (force) v4rsForce = true;
  if (v4rsT) return;
  const go = () => {
    cancelAnimationFrame(v4rsR); clearTimeout(v4rsT); v4rsT = 0; v4rsR = 0;
    const f = v4rsForce; v4rsForce = false;
    try { renderThread({ forceScroll: f }); } catch (e) { console.error(e); }
  };
  v4rsR = requestAnimationFrame(go);
  v4rsT = setTimeout(go, 90);
}

/* ---- 10. Read ticks in one write (was: one slow write, and one full redraw, per unread message) --------------- */
const v4rBusy = new Set();
async function velo4StampBatch(chatId, list) {
  const me = state.me.uid;
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200);
    const run = async (extras) => {
      const b = writeBatch(db);
      part.forEach((m) => {
        const ref = doc(db, 'chats', chatId, 'messages', m.id);
        if (extras) {
          const f = { status: 'read', ['readBy.' + me]: serverTimestamp() };
          if (!hasKey(m.deliveredTo, me)) f['deliveredTo.' + me] = serverTimestamp();
          b.update(ref, f);
        } else b.update(ref, { status: 'read' });
      });
      await b.commit();
    };
    try { await run(rcptExtras); }
    catch (e) {
      if (e && e.code === 'permission-denied' && rcptExtras) { rcptExtras = false; try { await run(false); continue; } catch (e2) { /* fall through */ } }
      for (const m of part) { try { await stampRead(chatId, m); } catch (e3) { /* ignore */ } }   // one deleted message must not block the rest
    }
  }
}
try {
  markIncomingAsRead = async function (chatId) {
    const chat = chats[chatId];
    if (!chat || !state.me) return;
    const me = state.me.uid;
    const unread = chat.messages.filter((m) => !m.system && m.from !== me && !m._pw && (m.status !== 'read' || (m.readBy && !hasKey(m.readBy, me))) && !v4rBusy.has(chatId + '/' + m.id));
    if (unread.length) {
      unread.forEach((m) => v4rBusy.add(chatId + '/' + m.id));
      velo4StampBatch(chatId, unread).catch(() => {}).then(() => unread.forEach((m) => v4rBusy.delete(chatId + '/' + m.id)));
    }
    if (unreadCount(chat) > 0) {
      updateDoc(doc(db, 'chats', chatId), { ['unreadBy.' + state.me.uid]: 0 }).catch(() => {});
      chat.unreadBy = Object.assign({}, chat.unreadBy, { [state.me.uid]: 0 });
    }
  };
} catch (e) { console.warn('velo4 receipts', e); }

/* ---- 11. Typing: only measure the box when the text really needs more (or less) room -------------------------- */
try {
  const lastAuto = autosizeComposer;                    // already frame-coalesced by section 3
  let lastLen = 0;
  const measured = () => {
    const el = byId('msgInput');
    const grew = el.value.length >= lastLen; lastLen = el.value.length;
    if (grew && el.style.height && el.scrollHeight <= el.clientHeight + 1) return;   // still fits: no layout flip
    lastAuto();
  };
  autosizeComposer = function () { measured(); };
} catch (e) { console.warn('velo4 composer', e); }

/* ---- 12. Stay signed in -------------------------------------------------------------------------------------------
   Once you are in, Velo never shows the Welcome / Login screens again (not after a crash, a slow start, a lost
   connection or a Firebase hiccup) — only after you tap Log out (or delete the account).  The phone keeps:
     velo:session            {uid}                      "this phone is signed in"
     velo:me:<uid>           the saved profile          so Velo opens with no network at all
   native-bridge.js puts class "velo-in" on <html> from the very first paint: velo-native.css hides the login screens.   */
const V4S = 'velo:session';
function velo4Uid() {
  try {
    const s = JSON.parse(localStorage.getItem(V4S) || 'null');
    if (s && s.uid) return s.uid;
    if (localStorage.getItem('velo:warm') === '1') {                         // phones updated from 4.0.x: warm flag + verified flag
      const ids = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('velo:verified:') === 0 && localStorage.getItem(k) === '1') ids.push(k.slice(14)); }
      if (ids.length === 1) return ids[0];
    }
  } catch (e) { /* ignore */ }
  return '';
}
function velo4HasSession(uid) { const u = velo4Uid(); return !!u && (!uid || u === uid); }
function velo4SessionSet() {
  try {
    const me = state.me;
    if (!me || !me.uid) return;
    localStorage.setItem(V4S, JSON.stringify({ uid: me.uid, at: Date.now() }));
    document.documentElement.classList.add('velo-in');
    const save = () => {
      const m = state.me;
      if (!m || m.uid !== me.uid) return;
      const drop = (k, v) => (v && typeof v === 'object' && (v.type === 'firestore/timestamp/1.0' || ('seconds' in v && 'nanoseconds' in v))) ? undefined : v;
      try { localStorage.setItem('velo:me:' + m.uid, JSON.stringify(m, drop)); }
      catch (e) { try { const c = Object.assign({}, m); delete c.photo; localStorage.setItem('velo:me:' + m.uid, JSON.stringify(c, drop)); } catch (e2) { /* storage full */ } }
    };
    save(); setTimeout(save, 4000);
  } catch (e) { /* ignore */ }
}
function velo4SessionClear() {
  try {
    const uid = velo4Uid();
    localStorage.removeItem(V4S);
    if (uid) localStorage.removeItem('velo:me:' + uid);
    localStorage.removeItem('velo:warm');
    document.documentElement.classList.remove('velo-in');
    velo4Banner(false);
  } catch (e) { /* ignore */ }
}
function velo4Cached() {
  try { const uid = velo4Uid(); const j = uid && localStorage.getItem('velo:me:' + uid); const p = j ? JSON.parse(j) : null; return p && p.uid ? p : null; } catch (e) { return null; }
}
let v4Ghost = false, v4GhostT = 0;
function velo4Banner(show) {
  try {
    let b = byId('veloSessionBanner');
    if (!show) { if (b) b.remove(); return; }
    if (b) return;
    b = document.createElement('button');
    b.type = 'button'; b.id = 'veloSessionBanner'; b.className = 'v4-session-banner';
    b.textContent = 'Not connected to your account. Tap to sign in again';
    b.addEventListener('click', () => {
      confirmAction('Sign in again?', 'Velo could not reconnect to your account. You can sign in again — your chats stay safe on the server.', async () => {
        velo4SessionClear();
        try { await logoutAccount(); } catch (e) { /* ignore */ }
        showScreen('screen-welcome');
      }, 'Sign in');
    });
    document.body.appendChild(b);
  } catch (e) { /* ignore */ }
}
/* called first when Firebase says "nobody is signed in": returns true when this phone should stay in the app */
async function velo4KeepSession() {
  const uid = velo4Uid();
  if (!uid) return false;
  if (!authReady) {                                                         // start-up: open the app from the saved copy
    let me = null;
    try { const s = await getDocFromCache(doc(db, 'veloUsers', uid)); if (s && s.exists()) me = Object.assign({ uid }, s.data()); } catch (e) { me = null; }
    if (!me) me = velo4Cached();
    if (!me) return false;                                                  // nothing saved at all: normal sign-in
    if (authReady) return true;
    state.me = me;
    authReady = true; window.__veloBooted = true;
    v4Ghost = true;
    splashLoggedIn();
    enterApp({ onFirstLoad: () => { try { localStorage.setItem('velo:warm', '1'); } catch (e) { /* ignore */ } hideSplash(); } });
  }
  clearTimeout(v4GhostT);
  v4GhostT = setTimeout(() => { if (velo4Uid() && !auth.currentUser && navigator.onLine !== false) velo4Banner(true); }, 20000);
  return true;
}
/* Firebase found the account again after we opened from the saved copy */
function velo4AuthBack(user) {
  clearTimeout(v4GhostT);
  velo4Banner(false);
  if (!v4Ghost) return;
  v4Ghost = false;
  try {
    if (!state.me || state.me.uid !== user.uid) return;
    getDoc(doc(db, 'veloUsers', user.uid)).then((s) => { if (s && s.exists() && state.me && state.me.uid === user.uid) Object.assign(state.me, s.data()); }).catch(() => {});
    startBanWatch(); ensureUserFields().catch(() => {});
    attachChatsListener(); attachCallsListener(); startPresence();
    if (state.currentChatId && chats[state.currentChatId]) { attachMessagesListener(state.currentChatId); attachTypingListener(state.currentChatId); }
    pushLogin();
  } catch (e) { console.warn('velo4 auth back', e); }
}
/* Firebase normally answers within a moment. If it has not after 5 seconds, a signed-in phone opens from its saved copy anyway
   (instead of waiting in front of an empty screen); when Firebase answers later, velo4AuthBack() reconnects. */
setTimeout(() => { try { if (!authReady && velo4Uid()) velo4KeepSession(); } catch (e) { /* ignore */ } }, 5000);
/* ---- 13. Ask the phone to keep Velo's saved chats (so Android does not tidy them away when it is short of space) ---- */
try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* ignore */ }
