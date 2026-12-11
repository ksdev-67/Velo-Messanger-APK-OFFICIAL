/* ==============================================================================================
   Velo 4.0.0 polish.  shared/prepare-web.mjs pastes this at the END of app.js (module scope), so it can use
   chats, state, byId, renderThread ...   Functions called by the small patches prepare-web.mjs makes in app.js
   are named velo4*.  Everything here is wrapped so a mistake can never stop the app from starting.
   ============================================================================================== */

/* ---- 1. Instant sending: the bubble shows in the same tick as the Send tap -------------------------------
   The message is saved with Firestore under a client-made id.  Until Firestore reports it (a few ms later,
   even offline) a temporary copy with the SAME id shows (clock tick).  When the saved message arrives it
   replaces the temporary copy, so nothing flickers or doubles.  Messages stay in the database (history,
   other devices and backups need them) - only the temporary on-screen copy is dropped.                   */
const velo4Outbox = {};
function velo4OutboxAdd(ref, res, data) {
  try {
    const m = /(?:^|\/)chats\/([^/]+)\/messages$/.exec((ref && ref.path) || '');
    if (!m || !state.me || !data || data.from !== state.me.uid || data.system) return;
    const chatId = m[1], chat = chats[chatId];
    if (!chat) return;
    const msg = Object.assign({}, data, { id: res.id, ts: Date.now(), _pending: true, _at: Date.now() });
    (velo4Outbox[chatId] = velo4Outbox[chatId] || []).push(msg);
    chat.messages = (chat.messages || []).concat([msg]);
    if (state.currentChatId === chatId) renderThread({ forceScroll: true });
  } catch (e) { /* the normal path still shows the message */ }
}
function velo4OutboxDrop(id) {
  try {
    Object.keys(velo4Outbox).forEach((chatId) => {
      const before = velo4Outbox[chatId].length;
      velo4Outbox[chatId] = velo4Outbox[chatId].filter((m) => m.id !== id);
      if (velo4Outbox[chatId].length !== before && chats[chatId]) {
        chats[chatId].messages = (chats[chatId].messages || []).filter((m) => !(m._pending && m.id === id));
        if (state.currentChatId === chatId) renderThread();
      }
    });
  } catch (e) { /* ignore */ }
}
function velo4OutboxMerge(chatId, msgs) {
  try {
    const box = velo4Outbox[chatId];
    if (!box || !box.length) return msgs;
    const have = new Set(msgs.map((m) => m.id)), now = Date.now();
    const keep = box.filter((m) => !have.has(m.id) && now - m._at < 120000);
    velo4Outbox[chatId] = keep;
    return keep.length ? msgs.concat(keep).sort((a, b) => a.ts - b.ts) : msgs;
  } catch (e) { return msgs; }
}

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
        try { velo4OutboxDrop(id); await deleteDoc(doc(db, 'chats', chatId, 'messages', id)); } catch (err) { console.error(err); failed++; }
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
