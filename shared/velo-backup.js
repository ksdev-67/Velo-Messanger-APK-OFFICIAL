// =====================================================================
// VELO 4.0 — BACK UP TO THE PHONE
//   This block is pasted into app.js by shared/prepare-web.mjs (just before the "restore" section),
//   so it can use the app's own chat / Drive / progress helpers.
//
//   Settings > Privacy > "Back Up To" picks the destination:
//        'both'   = this phone + Google Drive
//        'drive'  = Google Drive only          (the way it always worked)
//        'device' = this phone only
//   On the phone the chats are written (by the Android side: VeloBackup.java) to
//        <Velo Business | Velo Messenger> / BackUPs / Chats / <chat name> / Messages  (messages.json + ReadMessagesHere.md)
//                                                                         / Medias    (photos, voice messages)
//   While it runs a progress pop-up (with an X) is shown, and the phone shows a progress notification.
// =====================================================================
const VB = { pct: 0, service: false, waitingPerm: false, resume: false };
const vbNative = () => (window.VeloAndroid && typeof window.VeloAndroid.backupBegin === 'function') ? window.VeloAndroid : null;
const vbAppName = () => APP_KIND === 'business' ? 'Velo Business' : 'Velo Messenger';
const vbWantsDevice = (d) => d === 'both' || d === 'device';
const vbWantsDrive = (d) => d === 'both' || d === 'drive';
function vbDest() { const v = localStorage.getItem('velo:backupDest'); return v === null ? 'drive' : v; }
function vbSetDest(v) { try { localStorage.setItem('velo:backupDest', v); } catch (e) { /* ignore */ } }
function vbWhereText(d) {
  d = d === undefined ? vbDest() : d;
  const folder = vbAppName() + ' › BackUPs › Chats';
  if (d === 'both') return 'on this phone (' + folder + ') and in your Google Drive';
  if (d === 'device') return 'on this phone (' + folder + ')';
  if (d === 'drive') return 'in your own Google Drive';
  return 'nowhere yet — choose where to back up';
}
function vbAccessOk() {
  const n = vbNative(); if (!n) return false;
  try { return n.storageState() === 'ok' || localStorage.getItem('velo:backupDocs') === '1'; } catch (e) { return false; }
}
const vbMs = (ts) => {
  if (ts == null) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number') return ts;
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
};
const vbYield = () => new Promise((r) => { const ch = new MessageChannel(); ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });
const vbSafe = (s) => String(s || 'Chat').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60).trim() || 'Chat';
const vbDay = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const vbClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const vbStamp = (ms) => {
  const d = new Date(ms || Date.now()), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
};
const VB_EXT = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/avif': 'avif',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'video/mp4': 'mp4', 'video/webm': 'webm' };

// ----- names -----
function vbChatName(id, c) {
  try { const live = chats[id]; if (live) { const n = chatDisplayName(live); if (n && n !== 'Unknown user') return n; } } catch (e) { /* ignore */ }
  if (c.isNote) return 'My Note';
  if (c.isGroup) return c.name || 'Group';
  const other = (c.participants || []).find((p) => p !== state.me.uid);
  return (other && (contactNicknames[other] || (contacts[other] && contacts[other].name))) || ('Chat ' + String(id).slice(0, 6));
}
function vbSender(uid, chatName, isGroup) {
  if (uid && uid === state.me.uid) return 'You';
  const n = uid && (contactNicknames[uid] || (contacts[uid] && contacts[uid].name));
  return n || (!isGroup && chatName) || 'Someone';
}
function vbFolderName(name, id, used) {
  let f = vbSafe(name);
  if (used.has(f.toLowerCase())) f = vbSafe(name + ' (' + String(id).slice(0, 4) + ')');
  used.add(f.toLowerCase());
  return f;
}

// ----- writing to the phone -----
function vbWriteError(r) { const e = new Error(String(r).replace(/^error:\s*/, '')); e.code = 'vb-write'; return e; }
function vbWriteText(rel, text) {
  const n = vbNative(); let p = 0, first = true; const CH = 900000;
  while (p < text.length || first) {
    let end = Math.min(text.length, p + CH);
    if (end < text.length) { const c = text.charCodeAt(end - 1); if (c >= 0xD800 && c <= 0xDBFF) end -= 1; }   // never split an emoji in two
    const r = n.backupWrite(rel, text.slice(p, end), !first);
    if (r !== 'ok') throw vbWriteError(r);
    p = end; first = false;
  }
}
function vbWriteB64(rel, b64) {
  const n = vbNative(); const CH = 786432;                      // a multiple of 4, so every piece decodes on its own
  for (let p = 0, first = true; p < b64.length || first; p += CH, first = false) {
    const r = n.backupWriteB64(rel, b64.slice(p, p + CH), !first);
    if (r !== 'ok') throw vbWriteError(r);
  }
}
function vbParseData(u) {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),/.exec(u);
  if (!m) return null;
  const rest = u.slice(m[0].length);
  if (/;base64/i.test(m[2])) return { mime: (m[1] || '').toLowerCase(), b64: rest };
  try { return { mime: (m[1] || '').toLowerCase(), b64: btoa(decodeURIComponent(rest)) }; } catch (e) { return null; }
}
function vbCheckCancel() {
  const n = vbNative();
  let c = bk.cancel;
  if (!c && n) { try { c = !!n.backupCancelled(); } catch (e) { /* ignore */ } }
  if (c) { const e = new Error('cancelled'); e.code = 'vb-cancel'; throw e; }
}

// ----- ReadMessagesHere.md -----
function vbBody(r) {
  const file = (f) => '[' + f.split('/').pop() + '](../' + encodeURI(f) + ')';
  if (r.system) return 'ℹ️ ' + (r.text || '');
  if (r.kind === 'image') return '📷 Photo' + (r.mediaFile ? ' — ' + file(r.mediaFile) : r.mediaOmitted ? ' (photos were left out of this backup)' : '') + (r.text ? '\n' + r.text : '');
  if (r.kind === 'voice') {
    const d = Number(r.duration) || 0;
    return '🎤 Voice message' + (d ? ' (' + Math.floor(d / 60) + ':' + String(Math.round(d % 60)).padStart(2, '0') + ')' : '') + (r.mediaFile ? ' — ' + file(r.mediaFile) : r.mediaOmitted ? ' (voice messages were left out of this backup)' : '');
  }
  if (r.kind === 'poll') return '📊 Poll: ' + (r.question || '') + (Array.isArray(r.options) ? '\n' + r.options.map((o) => '• ' + (o && o.text != null ? o.text : o)).join('\n') : '');
  if (r.kind === 'order') return '🛒 Order ' + (r.orderId || '') + (r.total != null ? ' — total ' + r.total + (r.cur ? ' ' + r.cur : '') : '') + (r.text ? '\n' + r.text : '');
  let t = r.text || '';
  if (r.link && r.link.url) t += (t ? '\n' : '') + '🔗 ' + r.link.url;
  return t;
}
function vbMarkdown(name, isGroup, rows, counts) {
  const L = [];
  const now = Date.now();
  L.push('# ' + (isGroup ? 'Group: ' : 'Chat with ') + name, '');
  L.push('Backed up from **' + vbAppName() + '** on ' + vbDay(now) + ', ' + vbClock(now) + '  ');
  L.push(rows.length.toLocaleString() + (rows.length === 1 ? ' message' : ' messages') + (counts.photos ? ' · ' + counts.photos + (counts.photos === 1 ? ' photo' : ' photos') : '') + (counts.voices ? ' · ' + counts.voices + (counts.voices === 1 ? ' voice message' : ' voice messages') : '') + '  ');
  L.push('Photos and voice messages are in the **Medias** folder, next to the Messages folder.', '');
  let day = null;
  for (const r of rows) {
    const d = r.ts ? vbDay(r.ts) : 'Date unknown';
    if (d !== day) { day = d; L.push('', '## ' + d, ''); }
    const lines = String(vbBody(r)).split('\n');
    const who = r.system ? '' : '**' + r.fromName + ':** ';
    const lead = (r.forwarded ? '↪ Forwarded · ' : '');
    let first = '[' + (r.ts ? vbClock(r.ts) : '--:--') + '] ' + who + lead + lines[0];
    if (r.edited) lines[lines.length - 1] += ' (edited)';
    if (lines.length === 1 && r.edited) first += ' (edited)';
    const out = [first];
    for (let i = 1; i < lines.length; i++) out.push('    ' + lines[i]);      // indented, so text can never turn into headings or lists
    if (r.replyTo && (r.replyTo.text || r.replyTo.sender)) out.push('    ↩ Replying to ' + (r.replyTo.sender || 'a message') + ': “' + String(r.replyTo.text || '').slice(0, 90) + '”');
    L.push(out.join('  \n'), '');
  }
  return L.join('\n');
}

// ----- one chat -> its folder on the phone -----
async function vbWriteChat(o) {
  const { id, c, name, all, folder, media, base, span, i, total } = o;
  const isGroup = !!c.isGroup;
  const dir = 'Chats/' + folder + '/';
  const used = new Set();
  const rows = [], counts = { photos: 0, voices: 0 };
  const head = 'Chat ' + (i + 1) + ' of ' + total + ' · ' + name;
  for (let k = 0; k < all.length; k++) {
    const m = all[k], ms = vbMs(m.ts);
    const row = bkPack(m);
    row.ts = ms; row.at = ms ? new Date(ms).toISOString() : null; row.fromName = m.system ? '' : vbSender(m.from, name, isGroup);
    for (const key of Object.keys(row)) {
      const v = row[key];
      if (typeof v !== 'string' || v.length < 2000 || !/^data:/.test(v)) continue;
      delete row[key];
      if (!media) { row.mediaOmitted = true; continue; }
      const parsed = vbParseData(v);
      if (!parsed) { row.mediaOmitted = true; continue; }
      const isVoice = m.kind === 'voice' || /^audio\//.test(parsed.mime);
      const ext = VB_EXT[parsed.mime] || (parsed.mime.split('/')[1] || 'bin').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
      let fname = vbStamp(ms) + '_' + (isVoice ? 'voice' : 'photo') + '_' + String(m.id || k).replace(/[^A-Za-z0-9]/g, '').slice(-6);
      let n = 1; const stem = fname; while (used.has(fname)) fname = stem + '-' + (++n);
      used.add(fname);
      vbWriteB64(dir + 'Medias/' + fname + '.' + ext, parsed.b64);
      row.mediaFile = 'Medias/' + fname + '.' + ext;
      if (isVoice) counts.voices++; else counts.photos++;
      vbProgress(base + span * 0.9 * ((k + 1) / all.length), head, (isVoice ? 'Saving voice messages… ' : 'Saving photos… ') + (counts.photos + counts.voices));
      await vbYield(); vbCheckCancel();
    }
    rows.push(row);
    if (k % 60 === 59) { vbProgress(base + span * 0.9 * ((k + 1) / all.length), head, 'Saving messages… ' + (k + 1) + ' of ' + all.length); await vbYield(); vbCheckCancel(); }
  }
  vbProgress(base + span * 0.92, head, 'Writing ReadMessagesHere.md…');
  const me = state.me;
  const data = {
    format: 'velo-chat-backup', version: 1, app: APP_KIND, exportedAt: new Date().toISOString(),
    account: { uid: me.uid, name: me.name || '', veloId: me.veloId || '' },
    chat: { id, name, isGroup, isNote: !!c.isNote, participants: c.participants || [], disappearMs: c.disappearMs || 0 },
    messages: rows,
  };
  vbWriteText(dir + 'Messages/messages.json', JSON.stringify(data));
  vbWriteText(dir + 'Messages/ReadMessagesHere.md', vbMarkdown(name, isGroup, rows, counts));
  return counts;
}

// ----- the progress pop-up + notification -----
function vbProgress(pct, detail, sub) {
  pct = Math.max(0, Math.min(100, Math.round(pct)));
  VB.pct = pct;
  byId('bkRunPct').textContent = pct + '%';
  byId('bkRunBar').style.width = Math.max(2, pct) + '%';
  if (detail != null) byId('bkRunDetail').textContent = detail;
  if (sub != null) byId('bkRunSub').textContent = sub;
  bkProgress(pct, [detail, sub].filter(Boolean).join(' · '));
  const n = vbNative();
  if (n && VB.service) { try { n.backupProgress(pct, [detail, sub].filter(Boolean).join(' · ')); } catch (e) { /* ignore */ } }
}
function vbOpenRun(dest, folder, quiet) {
  if (dest) {
    const card = byId('bkRunCard');
    card.classList.add('running'); card.classList.remove('failed');
    byId('bkRunTitle').textContent = vbWantsDevice(dest) ? 'Backing up your chats' : 'Backing up to Google Drive';
    byId('bkRunPct').textContent = '0%'; byId('bkRunBar').style.width = '2%';
    byId('bkRunDetail').textContent = 'Getting ready…'; byId('bkRunSub').textContent = '';
    const pathEl = byId('bkRunPath');
    if (folder && folder.path) { pathEl.textContent = 'Saving to: ' + folder.path + (folder.where === 'documents' ? '  (Documents folder)' : ''); pathEl.classList.remove('hidden'); }
    else { pathEl.textContent = ''; pathEl.classList.add('hidden'); }
    byId('bkRunNote').classList.remove('hidden');
    const cb = byId('bkRunCancel'); cb.classList.remove('hidden'); cb.disabled = false; cb.textContent = 'Cancel backup';
    byId('bkRunHide').textContent = 'Run in background';
  }
  if (!quiet) showModal('bkRunModal');
}
function vbFinish(st, text) {
  const ok = st === 'done';
  const title = ok ? 'Backup complete' : st === 'cancelled' ? 'Backup cancelled' : 'Backup did not finish';
  const card = byId('bkRunCard');
  card.classList.remove('running'); card.classList.toggle('failed', !ok);
  byId('bkRunTitle').textContent = title;
  byId('bkRunPct').textContent = (ok ? 100 : VB.pct) + '%';
  if (ok) byId('bkRunBar').style.width = '100%';
  byId('bkRunDetail').textContent = text; byId('bkRunSub').textContent = '';
  byId('bkRunNote').classList.add('hidden'); byId('bkRunCancel').classList.add('hidden');
  byId('bkRunHide').textContent = 'Done';
  const n = vbNative();
  if (n && VB.service) { try { n.backupEnd(ok, text); } catch (e) { /* ignore */ } }
  VB.service = false;
  bk.busy = false; bk.cancel = false;
  setBtnLoading(byId('driveBackupBtn'), false);
  bkProgress(100, title);
  bkProgressDone();
  refreshBackupStatus();
  if (!byId('bkRunModal').classList.contains('show')) toast(ok ? 'Backup complete' : title);
}
byId('restoreModal').insertAdjacentHTML('afterend',
  '<div class="modal-wrap" id="bkRunModal"><div class="modal-card vb-run running" id="bkRunCard">' +
    '<div class="vb-ic"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 7.97"/><path d="M12 12v8M9 15l3-3 3 3"/></svg></div>' +
    '<h3 id="bkRunTitle">Backing up your chats</h3>' +
    '<div class="vb-pct" id="bkRunPct">0%</div>' +
    '<div class="vb-bar"><i id="bkRunBar"></i></div>' +
    '<div class="vb-detail" id="bkRunDetail">Getting ready…</div>' +
    '<div class="vb-sub" id="bkRunSub"></div>' +
    '<div class="vb-path hidden" id="bkRunPath"></div>' +
    '<p class="vb-note" id="bkRunNote">You can close this. The backup keeps running in the background and its progress shows in your notifications.</p>' +
    '<div class="btn-row"><button class="btn btn-outline vb-cancel" id="bkRunCancel" type="button">Cancel backup</button><button class="btn btn-primary" id="bkRunHide" type="button" data-dismiss>Run in background</button></div>' +
  '</div></div>' +
  '<div class="modal-wrap" id="bkPermModal"><div class="modal-card vb-perm">' +
    '<h3>Allow Velo to save backups</h3>' +
    '<p>To make the “<b id="bkPermName"></b>” folder on your phone, Android needs you to switch on <b>Allow access to manage all files</b> for Velo.</p>' +
    '<ol class="vb-steps"><li>Tap <b>Allow</b></li><li>Switch on <b>Allow access to manage all files</b></li><li>Come back to Velo</li></ol>' +
    '<div class="vb-stack"><button class="btn btn-primary" id="bkPermAllow" type="button">Allow</button>' +
    '<button class="btn btn-outline" id="bkPermDocs" type="button">Save in my Documents folder instead</button>' +
    '<button class="btn btn-ghost" id="bkPermLater" type="button">Not now</button></div>' +
  '</div></div>');
byId('bkPermName').textContent = vbAppName();
byId('bkRunCancel').addEventListener('click', () => { bk.cancel = true; const b = byId('bkRunCancel'); b.disabled = true; b.textContent = 'Cancelling…'; });
byId('bkRunHide').addEventListener('click', () => hideModal('bkRunModal'));
byId('bkCard').addEventListener('click', () => { if (bk.busy) showModal('bkRunModal'); });

// ----- permission -----
function vbEnsureAccess(resume) {
  if (vbAccessOk()) return true;
  VB.resume = !!resume;
  showModal('bkPermModal');
  return false;
}
byId('bkPermAllow').addEventListener('click', () => {
  hideModal('bkPermModal');
  const n = vbNative(); if (!n) return;
  VB.waitingPerm = true;
  try { n.requestStorage(); } catch (e) { VB.waitingPerm = false; }
});
byId('bkPermDocs').addEventListener('click', () => {
  hideModal('bkPermModal');
  try { localStorage.setItem('velo:backupDocs', '1'); } catch (e) { /* ignore */ }
  vbSyncToggles();
  toast('Backups will be saved in your Documents folder');
  if (VB.resume) { VB.resume = false; veloBackupNow(false); }
});
function vbPermBack() {
  if (!VB.waitingPerm) return;
  const n = vbNative(); if (!n) return;
  let ok = false;
  try { ok = n.storageState() === 'ok'; } catch (e) { /* ignore */ }
  VB.waitingPerm = false;
  vbSyncToggles();
  if (ok) {
    try { localStorage.removeItem('velo:backupDocs'); } catch (e) { /* ignore */ }
    toast('Allowed — backups will go in the “' + vbAppName() + '” folder');
    if (VB.resume) { VB.resume = false; veloBackupNow(false); }
  } else toast('Access was not switched on');
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') vbPermBack(); });
window.addEventListener('focus', vbPermBack);

// ----- Settings: "Back Up To" switches -----
function vbSyncToggles() {
  const d = vbDest();
  [['toggleDestBoth', 'both'], ['toggleDestDrive', 'drive'], ['toggleDestDevice', 'device']].forEach(([id, v]) => {
    const el = byId(id); el.checked = d === v;
    const row = el.closest('.toggle-row'); if (row) row.classList.toggle('on', d === v);
  });
  const note = byId('vbNote');
  if (!note) return;
  let t = d ? 'Saved ' + vbWhereText(d) + '.' : 'Turn one on to choose where your backups are saved.';
  if (vbWantsDevice(d)) {
    if (!vbNative()) t += ' (Saving to the phone works in the Velo app.)';
    else if (!vbAccessOk()) t += ' Velo will ask for permission the first time.';
    else if (localStorage.getItem('velo:backupDocs') === '1') t += ' (In the Documents folder.)';
  }
  note.textContent = t;
}
[['toggleDestBoth', 'both'], ['toggleDestDrive', 'drive'], ['toggleDestDevice', 'device']].forEach(([id, v]) => {
  byId(id).addEventListener('change', (e) => {
    if (!e.target.checked) { vbSetDest(''); vbSyncToggles(); return; }
    vbSetDest(v); vbSyncToggles();
    if (vbWantsDevice(v)) { if (!vbNative()) toast('Saving to your phone works in the Velo app.'); else vbEnsureAccess(false); }
  });
});

// ----- run a backup -----
async function veloBackupNow(auto) {
  if (!state.me) return;
  if (bk.busy) { showModal('bkRunModal'); return; }
  const dest = vbDest();
  if (!dest) { toast('Turn on one of the “Back Up To” options first'); return; }
  const device = vbWantsDevice(dest), drive = vbWantsDrive(dest), nat = vbNative();
  if (device && !nat) { toast('Saving to your phone works in the Velo app.'); return; }
  let folder = null;
  if (device) {
    if (!vbAccessOk()) { vbEnsureAccess(true); return; }
    try { folder = JSON.parse(nat.backupBegin(localStorage.getItem('velo:backupDocs') === '1')); } catch (e) { folder = { ok: false, error: 'The phone did not answer' }; }
    if (!folder.ok) {
      if (folder.error === 'need-all-files' || folder.error === 'need-permission') { vbEnsureAccess(true); return; }
      toast('Could not make the backup folder: ' + folder.error); return;
    }
  }
  bk.busy = true; bk.cancel = false; VB.pct = 0;
  setBtnLoading(byId('driveBackupBtn'), true);
  VB.service = false;
  if (nat) { try { nat.backupServiceStart(device ? 'Backing up your chats' : 'Backing up to Google Drive'); VB.service = true; } catch (e) { /* ignore */ } }
  vbOpenRun(dest, folder, !!auto);
  try {
    let token = null, folderId = null;
    if (drive) {
      vbProgress(2, 'Connecting to Google Drive…', '');
      token = await ensureDriveAccessToken();
      vbProgress(4, 'Checking your Drive folder…', '');
      folderId = await findDriveFolder(token, true);
    }
    vbCheckCancel();
    const media = bkIncludeMedia();
    vbProgress(5, 'Finding your chats…', '');
    const snap = await getDocs(query(collection(db, 'chats'), where('participants', 'array-contains', state.me.uid)));
    const docs = snap.docs, total = docs.length;
    const readTo = drive ? (device ? 80 : 76) : 98;
    const span = (readTo - 5) / Math.max(1, total);
    const out = [], names = new Set();
    let msgCount = 0, photos = 0, voices = 0;
    for (let i = 0; i < total; i++) {
      vbCheckCancel();
      const cd = docs[i], id = cd.id, c = cd.data();
      const name = vbChatName(id, c), base = 5 + span * i;
      vbProgress(base, 'Chat ' + (i + 1) + ' of ' + total + ' · ' + name, 'Reading messages…');
      const ms = await getDocs(query(collection(db, 'chats', id, 'messages'), orderBy('ts', 'asc')));
      const fsMsgs = ms.docs.map((m) => Object.assign({ id: m.id }, m.data()));
      const have = new Set(fsMsgs.map((m) => m.id));
      const localImgs = ((chats[id] && chats[id].messages) || []).filter((m) => m.kind === 'image' && !have.has(m.id));   // photos that only exist on this phone
      const all = [...fsMsgs, ...localImgs].sort((a, b) => vbMs(a.ts) - vbMs(b.ts));
      msgCount += all.length;
      if (device) {
        const r = await vbWriteChat({ id, c, name, all, folder: vbFolderName(name, id, names), media, base, span, i, total });
        photos += r.photos; voices += r.voices;
      }
      if (drive) {
        out.push({ id, name: c.name || null, isGroup: !!c.isGroup, isNote: !!c.isNote, participants: c.participants || [], disappearMs: c.disappearMs || 0, createdAt: bkPack(c.createdAt) || null,
          messages: all.map((m) => { const p = bkPack(m); return media ? p : bkStripMedia(p); }) });
      }
      await vbYield();
    }
    let bytes = 0;
    if (drive) {
      vbCheckCancel();
      vbProgress(readTo, 'Preparing your Google Drive backup…', '');
      const me = state.me;
      const json = JSON.stringify({
        format: 'velo-backup', version: 2, app: APP_KIND, exportedAt: new Date().toISOString(), includeMedia: media,
        account: { uid: me.uid, name: me.name, email: me.email, veloId: me.veloId, phone: me.phone || '' },
        stats: { chats: out.length, messages: msgCount },
        contactNames: Object.assign({}, contactNicknames), settings: bkSettings(), chats: out,
      });
      bytes = json.length;
      vbProgress(readTo + 8, 'Uploading ' + bkSize(bytes) + ' to Google Drive…', '');
      await driveUpsert(token, folderId, BK_FILE, json);
    }
    bkSetMeta({ at: Date.now(), bytes, chats: total, messages: msgCount, where: dest, path: folder ? folder.path : '' });
    const parts = [total + (total === 1 ? ' chat' : ' chats'), msgCount.toLocaleString() + (msgCount === 1 ? ' message' : ' messages')];
    if (photos) parts.push(photos + (photos === 1 ? ' photo' : ' photos'));
    if (voices) parts.push(voices + (voices === 1 ? ' voice message' : ' voice messages'));
    vbFinish('done', parts.join(' · '));
  } catch (err) {
    if (err && err.code === 'vb-cancel') vbFinish('cancelled', device ? 'Stopped. What was already saved stays on your phone.' : 'Stopped. Nothing was uploaded.');
    else if (err && err.code === 'vb-write') { console.error('backup', err); vbFinish('failed', 'Could not save to your phone: ' + err.message); }
    else { console.error('backup', err); vbFinish('failed', bkFail(err)); }
  }
}
// "Back up now" when the backup is due: no question needed if nothing has to be signed in to
function vbAutoDirect() {
  const d = vbDest();
  if (!d) return false;
  if (d === 'device') return vbAccessOk();
  return !!(driveAccessToken && Date.now() < driveTokenExpiresAt) && (d === 'drive' || vbAccessOk());
}
window.veloBackupNow = veloBackupNow;
vbSyncToggles();
