
/* ===================== VELO 4.0 — links + "Share to Velo" (added by shared/prepare-web.mjs; runs inside app.js) ===================== */
const VELO_LINK_BASE = 'https://ksvelo.vercel.app/veloapp/chat/';
const veloMyLink = () => (state.me && state.me.veloId) ? VELO_LINK_BASE + encodeURIComponent(state.me.veloId) : '';
let veloIncomingBusy = false;

// A Velo link was opened (https://ksvelo.vercel.app/veloapp/chat/<Velo ID>  or  .../chat/g/<group id>)
async function veloOpenLink(path) {
  const m = /^\/veloapp\/chat\/(?:(g)\/)?([^/?#]+)/.exec(String(path || ''));
  if (!m) return;
  let slug = m[2];
  try { slug = decodeURIComponent(slug); } catch (e) { /* keep as is */ }
  slug = slug.trim();
  if (!slug) return;
  if (chats[slug]) { openChat(slug); return; }                                   // a chat or group I am already in
  if (m[1] === 'g') { toast('You are not in this group yet. Ask an admin to add you.'); return; }
  let user = null;
  try { user = await findUserByVeloId(slug); if (!user && slug !== slug.toLowerCase()) user = await findUserByVeloId(slug.toLowerCase()); } catch (e) { console.error(e); }
  if (!user) { toast('This Velo link does not match anyone — or you are offline.'); return; }
  if (user.id === state.me.uid) { toast('That is your own Velo link'); return; }
  await handleFoundUser(user.id);                                                  // opens the chat (creates it the first time)
}

function veloB64ToFile(info) {
  const bin = atob(info.b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], info.name || 'photo', { type: info.mime || 'image/jpeg' });
}

// send what was shared to one chat
async function veloShareTo(chatId, inc) {
  closeVeloSharePicker();
  openChat(chatId);
  const files = inc.files || [];
  let photos = 0, skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!/^image\//i.test(f.mime || '')) { skipped++; continue; }
    try {
      const info = JSON.parse(window.VeloAndroid.incomingFile(i) || 'null');
      if (!info || !info.b64) { skipped++; continue; }
      const dataUrl = await compressImageToDataURL(veloB64ToFile(Object.assign({ name: f.name, mime: f.mime }, info)), 1100, 0.7);
      if (dataUrl.length > 900 * 1024) { skipped++; continue; }
      if (await sendRichMessage({ kind: 'image', imgSrc: dataUrl, text: '' }, '📷 Photo')) photos++;
    } catch (e) { console.error(e); skipped++; }
  }
  const text = [inc.subject && inc.text && !String(inc.text).includes(inc.subject) ? inc.subject : '', inc.text || ''].filter(Boolean).join('\n').trim();
  if (text) await sendRichMessage({ text }, text);                  // the chat is open, so this is a normal text message
  if (skipped) toast(skipped + (skipped === 1 ? ' file' : ' files') + ' could not be sent yet — videos and big files arrive with the storage update.');
  else if (photos || text) toast('Sent');
}

let veloSharePickerEl = null;
function closeVeloSharePicker() { if (veloSharePickerEl) { veloSharePickerEl.remove(); veloSharePickerEl = null; } }
function veloOpenSharePicker(inc) {
  closeVeloSharePicker();
  const files = inc.files || [];
  const what = [];
  const nImg = files.filter(f => /^image\//i.test(f.mime || '')).length;
  if (nImg) what.push(nImg + (nImg === 1 ? ' photo' : ' photos'));
  if (files.length - nImg) what.push((files.length - nImg) + (files.length - nImg === 1 ? ' file' : ' files'));
  if ((inc.text || '').trim()) what.push('text');
  const el = document.createElement('div');
  el.className = 'modal-wrap show vsh-wrap';
  el.innerHTML = '<div class="modal-card vsh-card"><button type="button" class="vsh-x" data-close aria-label="Close">' +
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>' +
    '<div class="vsh-title">Send to…</div><div class="vsh-what">' + escapeHTML(what.join(' + ') || 'Shared item') + '</div>' +
    '<input class="vsh-search" type="search" placeholder="Search chats" autocomplete="off"><div class="vsh-list"></div></div>';
  (document.getElementById('app') || document.body).appendChild(el);
  veloSharePickerEl = el;
  const list = el.querySelector('.vsh-list'), search = el.querySelector('.vsh-search');
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    const rows = Object.values(chats).filter(c => !c.isNote && c.participants && c.participants.length).filter(c => !q || chatDisplayName(c).toLowerCase().includes(q))
      .sort((a, b) => (lastMessage(b)?.ts || 0) - (lastMessage(a)?.ts || 0));
    list.innerHTML = rows.length ? rows.map(c => '<button type="button" class="vsh-row" data-id="' + escapeHTML(c.id) + '"><span class="vsh-av">' + escapeHTML((chatDisplayName(c) || '?').trim().charAt(0).toUpperCase()) + '</span><span class="vsh-nm">' + escapeHTML(chatDisplayName(c)) + '</span><span class="vsh-sub">' + (c.isGroup ? 'Group' : 'Chat') + '</span></button>').join('')
      : '<div class="vsh-empty">No chats yet. Add a contact in Velo first.</div>';
  };
  paint();
  search.addEventListener('input', paint);
  el.addEventListener('click', (e) => {
    if (e.target === el || (e.target.closest && e.target.closest('.vsh-x'))) { closeVeloSharePicker(); return; }
    const row = e.target.closest && e.target.closest('.vsh-row');
    if (row) veloShareTo(row.getAttribute('data-id'), inc).catch((err) => { console.error(err); toast('Could not send.'); });
  });
}

async function veloHandleIncoming() {
  if (veloIncomingBusy || !state.me || !window.VeloAndroid || !window.VeloAndroid.takeIncoming) return;   // signed out: it stays waiting until sign-in
  let raw = '';
  try { raw = window.VeloAndroid.takeIncoming(); } catch (e) { return; }
  if (!raw) return;
  let inc = null;
  try { inc = JSON.parse(raw); } catch (e) { return; }
  veloIncomingBusy = true;
  try {
    if (inc.kind === 'link') await veloOpenLink(inc.path);
    else if (inc.kind === 'share') veloOpenSharePicker(inc);
  } catch (e) { console.error(e); }
  finally { veloIncomingBusy = false; }
}
window.veloIncoming = veloHandleIncoming;
window.veloOpenLink = veloOpenLink;                      // (also lets a pasted/opened link be tested in a browser)

// Settings > "My Velo link": copy and share
document.addEventListener('click', (e) => {
  const row = e.target.closest && e.target.closest('#shareMyLinkRow');
  if (!row) return;
  e.preventDefault();
  const link = veloMyLink();
  if (!link) { toast('Your Velo ID is not ready yet'); return; }
  const copied = () => toast('Your Velo link was copied');
  const fallback = () => { try { const t = document.createElement('textarea'); t.value = link; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); copied(); } catch (x) { toast(link); } };
  try { navigator.clipboard.writeText(link).then(copied, fallback); } catch (x) { fallback(); }
  try { if (navigator.share) navigator.share({ title: 'Chat with me on Velo', url: link }).catch(() => {}); } catch (x) { /* the link is already copied */ }
});
/* ===================== end of Velo 4.0 links + share ===================== */
