/* Infinidia Designers Contest portal - single-file front end (no build step). */
(() => {
const C = window.IDC_CONFIG;
const $app = document.getElementById('app');
const sb = supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);

const S = {
  session: null, profile: null, settings: {}, tab: null, authTab: 'signin',
  briefId: null, pending: [], grade: { briefId: null, filter: 'all', list: [], idx: 0, scores: {} },
  reqFilter: 'pending', reqSearch: ''
};

/* ------------------------------------------------------------ helpers */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const pub = (bucket, path) => path ? sb.storage.from(bucket).getPublicUrl(path).data.publicUrl : '';
const fmt = d => d ? new Date(d).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const role = () => S.profile && S.profile.role;
const isStaff = () => role() === 'admin' || role() === 'judge';
const maxPer = () => Number(S.settings.max_per_brief || 6);
const criteria = () => S.settings.criteria || [];
const uid = () => S.session.user.id;
const linkOk = u => /^https?:\/\//i.test(u || '');

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
}
function setMsg(id, text, kind = 'err') {
  const el = document.getElementById(id); if (!el) return;
  el.className = 'msg ' + kind + (text ? '' : ' hidden'); el.textContent = text || '';
}
async function fetchAll(build) { // get past Supabase's 1000-row page limit
  let out = [], from = 0;
  for (;;) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out = out.concat(data); if (data.length < 1000) break; from += 1000;
  }
  return out;
}
function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.l = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin"></span>' + (label || ''); }
  else { btn.disabled = false; btn.innerHTML = btn.dataset.l || btn.innerHTML; }
}
async function compress(file, maxEdge = 1800, target = 500 * 1024) {
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height)), q = 0.88, blob;
  for (let i = 0; i < 10; i++) {
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
    blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));
    if (blob.size <= target) break;
    if (q > 0.62) q -= 0.08; else scale *= 0.85;
  }
  return blob;
}
function toLocalInput(d) { const x = new Date(d); return new Date(x - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name; a.click();
}
const csvCell = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
function portalUrl() { return location.href.split('#')[0].split('?')[0]; }
function openModal(html, narrow) {
  closeModal();
  const m = document.createElement('div'); m.className = 'modal'; m.id = 'modal';
  m.innerHTML = `<div class="box ${narrow ? 'narrow' : ''}"><button class="x" data-act="closeModal">&times;</button>${html}</div>`;
  document.body.appendChild(m);
}
function closeModal() { const m = document.getElementById('modal'); if (m) m.remove(); }
function lightbox(src) {
  const l = document.createElement('div'); l.className = 'lightbox'; l.innerHTML = `<img src="${esc(src)}">`;
  l.onclick = () => l.remove(); document.body.appendChild(l);
}

/* ------------------------------------------------------------ boot */
async function loadSettings() {
  const { data } = await sb.from('settings').select('*');
  S.settings = {}; (data || []).forEach(r => S.settings[r.key] = r.value);
}
async function loadProfile() {
  const { data } = await sb.rpc('my_profile');
  S.profile = data;
  if (!data) { await sb.auth.signOut(); S.session = null; return; }
  await loadSettings();
  S.tab = role() === 'participant' ? 'briefs' : 'grade';
}
async function boot() {
  try {
    const { data } = await Promise.race([sb.auth.getSession(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000))]);
    S.session = data.session;
    if (S.session) await loadProfile();
  } catch (e) {
    // service unreachable (e.g. paused project): drop the local session and show the sign-in page instead of hanging
    S.session = null; S.profile = null;
    try { await sb.auth.signOut({ scope: 'local' }); } catch (_) {}
    S.bootError = 'The portal could not reach its database. If this keeps happening, tell the organizers.';
  }
  render();
}

/* ------------------------------------------------------------ render shell */
function tabsFor() {
  if (role() === 'participant') return [['briefs', 'Briefs'], ['results', 'My results']];
  const t = [['grade', 'Grade designs'], ['board', 'Leaderboard']];
  if (role() === 'admin') t.unshift(['requests', 'Registrations'], ['abriefs', 'Manage briefs']), t.push(['settings', 'Settings']);
  return t;
}
async function render() {
  if (!S.session || !S.profile) { $app.innerHTML = authView(); return; }
  const tabs = tabsFor();
  $app.innerHTML = `
  <header class="top">
    <div class="top-in">
      <img src="assets/logo.png" alt="Infinidia">
      <div class="brand">IDC Portal<small>Designers Contest</small></div>
      <div class="spacer"></div>
      <div class="who">${role() === 'participant' ? `<b>${esc(S.profile.code)}</b> · ` : `<span class="pill dark">${esc(role())}</span> `}${esc(S.profile.name || '')}</div>
      <button class="btn ghost sm" data-act="chpw">Change password</button>
      <button class="btn navy sm" data-act="signout">Sign out</button>
    </div>
    <nav class="tabs">${tabs.map(([k, l]) => `<button class="tab ${S.tab === k || (k === 'briefs' && S.tab === 'brief') ? 'on' : ''}" data-act="tab" data-t="${k}">${l}</button>`).join('')}</nav>
  </header>
  <main id="view"><div class="center muted">Loading…</div></main>`;
  const V = { briefs: vBriefs, brief: vBrief, results: vResults, grade: vGrade, board: vBoard, requests: vRequests, abriefs: vABriefs, settings: vSettings }[S.tab];
  try { $('#view').innerHTML = await V(); if (afterRender[S.tab]) afterRender[S.tab](); }
  catch (e) { $('#view').innerHTML = `<div class="msg err">${esc(e.message || e)}</div>`; }
}
const afterRender = {};

/* ------------------------------------------------------------ auth */
function authView() {
  const t = S.authTab, anim = !S.heroPlayed; S.heroPlayed = true; // play the heading animation once
  return `
  <section class="hero"><div class="hero-in">
    <div class="logo-card"><img src="assets/logo.png" alt="Infinidia Concept"></div>
    <div><span class="kicker">Push Your Pixels, Claim the Prize!</span>
    <h1 class="${anim ? 'runin' : ''}">${esc(C.CONTEST_NAME).split(' ').map((w, i) => `<span style="--i:${i}">${w}</span>`).join(' ')}</h1>
    <p>Your portal for the daily briefs, your submissions and your results.</p></div>
  </div></section>
  <div class="auth card">
    ${S.bootError ? `<div class="msg err" style="margin:0 0 12px">${esc(S.bootError)}</div>` : ''}
    <div class="tabs">
      <button class="tab ${t === 'signin' ? 'on' : ''}" data-act="authtab" data-t="signin">Sign in</button>
      <button class="tab ${t === 'activate' ? 'on' : ''}" data-act="authtab" data-t="activate">Activate</button>
      <button class="tab ${t === 'request' ? 'on' : ''}" data-act="authtab" data-t="request">Request access</button>
    </div>
    ${t === 'signin' ? `
    <form data-form="signin">
      <label>Participant ID <span class="muted small">(judges &amp; admin: use your email)</span></label>
      <input name="id" placeholder="IDC-014" required autocomplete="username">
      <label>Password</label>
      <input name="pw" type="password" required autocomplete="current-password">
      <button class="btn block">Sign in</button>
      <div id="m" class="msg hidden"></div>
      <p class="small muted" style="margin-top:14px">First time? Use <b>Activate</b> with the ID and code we sent you on WhatsApp. Forgot your password? Message the organizers.</p>
    </form>` : t === 'activate' ? `
    <form data-form="activate">
      <p class="small muted">Approved participants only. Enter the details from your WhatsApp message and choose a password.</p>
      <label>Participant ID</label><input name="id" placeholder="IDC-014" required>
      <label>Email you registered with</label><input name="email" type="email" required>
      <label>Activation code</label><input name="code" placeholder="8 characters" required>
      <label>Choose a password</label><input name="pw" type="password" minlength="8" required autocomplete="new-password">
      <label>Confirm password</label><input name="pw2" type="password" minlength="8" required autocomplete="new-password">
      <button class="btn block">Activate &amp; sign in</button>
      <div id="m" class="msg hidden"></div>
    </form>` : `
    <form data-form="request">
      <p class="small muted">Already paid? Fill this in. We'll approve your request and send your Participant ID and activation code on WhatsApp.</p>
      <label>Full name</label><input name="name" required>
      <div class="row"><div><label>Email</label><input name="email" type="email" required></div>
      <div><label>WhatsApp number</label><input name="phone" placeholder="+234…" required></div></div>
      <label>Payment reference / name used for payment</label><textarea name="note" required></textarea>
      <button class="btn block">Send request</button>
      <div id="m" class="msg hidden"></div>
    </form>`}
  </div>
  <p class="center small muted" style="padding:24px 0">© Infinidia Concept</p>`;
}
async function loginWith(email, pw) {
  const { data, error } = await sb.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error('Invalid ID or password.');
  S.session = data.session; await loadProfile();
  if (!S.profile) throw new Error('This account has no portal access yet. Contact the organizers.');
}

/* ------------------------------------------------------------ participant: briefs */
async function vBriefs() {
  const [{ data: briefs, error }, { data: subs }] = await Promise.all([
    sb.from('briefs').select('*').order('day_no'), sb.from('submissions').select('id,brief_id,is_late')]);
  if (error) throw error;
  const cards = [];
  for (let d = 1; d <= C.TOTAL_BRIEFS; d++) {
    const b = briefs.find(x => x.day_no === d);
    if (!b) { cards.push(`<div class="bcard locked"><div class="thumb">Coming soon</div><div class="bbody"><div class="day">Day ${d}</div><h3>Not released yet</h3><p class="small muted">A new brief drops each day.</p></div></div>`); continue; }
    const n = subs.filter(s => s.brief_id === b.id).length, open = new Date() <= new Date(b.deadline);
    cards.push(`<div class="bcard" data-act="openbrief" data-id="${b.id}">
      <div class="thumb" style="background-image:url('${esc(pub('flyers', b.flyer_path))}')">${b.flyer_path ? '' : 'Brief'}</div>
      <div class="bbody"><div class="day">Day ${d} · ${esc(b.category)}</div><h3>${esc(b.title)}</h3>
      <p class="small muted">${open ? 'Due ' + fmt(b.deadline) : 'Deadline passed'}</p>
      <span class="pill ${open ? 'ok' : 'late'}">${open ? 'Open' : 'Late entries flagged'}</span>
      <span class="pill">${n}/${maxPer()} submitted</span></div></div>`);
  }
  return `<h2>Your briefs</h2><div class="grid">${cards.join('')}</div>`;
}
async function vBrief() {
  const [{ data: b }, { data: mine }] = await Promise.all([
    sb.from('briefs').select('*').eq('id', S.briefId).single(),
    sb.from('submissions').select('*').eq('brief_id', S.briefId).order('created_at')]);
  const open = new Date() <= new Date(b.deadline), left = maxPer() - mine.length;
  return `
  <p><a href="#" data-act="tab" data-t="briefs">← All briefs</a></p>
  <div class="split">
    <div>${b.flyer_path ? `<img class="flyer" src="${esc(pub('flyers', b.flyer_path))}" data-act="zoom" data-src="${esc(pub('flyers', b.flyer_path))}" style="cursor:zoom-in">` : ''}</div>
    <div>
      <div class="day">Day ${b.day_no} · ${esc(b.category)}</div>
      <h1>${esc(b.title)}</h1>
      <p>${esc(b.description || '').replace(/\n/g, '<br>')}</p>
      <p><span class="pill ${open ? 'ok' : 'late'}">${open ? 'Due ' + fmt(b.deadline) : 'Deadline passed ' + fmt(b.deadline)}</span></p>
      ${!open ? '<div class="msg info">The deadline has passed. You can still submit, but your entries will be marked <b>late</b>.</div>' : ''}
      <div class="card" style="margin-top:18px">
        <h3>Submit designs <span class="muted small">(${mine.length}/${maxPer()} used)</span></h3>
        ${left <= 0 ? '<p class="muted">You have used all your slots for this brief. Delete one to upload a different design.</p>' : `
        <div class="dz" data-act="pick"><b>Tap to choose images</b><br><span class="small muted">JPG / PNG / WEBP · up to ${left} more · auto-compressed</span></div>
        <input id="file" type="file" accept="image/*" multiple class="hidden">
        <div class="previews" id="prev"></div>
        <label>Title / caption <span class="muted small">(optional)</span></label><input id="stitle" maxlength="80">
        <label>Behance or Drive link <span class="muted small">(optional)</span></label><input id="slink" placeholder="https://…">
        <button class="btn block" id="upbtn" data-act="upload" disabled>Submit</button>
        <div id="m" class="msg hidden"></div>`}
      </div>
    </div>
  </div>
  <h2 style="margin-top:30px">Your submissions for this brief</h2>
  ${mine.length ? `<div class="grid">${mine.map(s => `<div class="sub">
     <img src="${esc(pub('designs', s.file_path))}" data-act="zoom" data-src="${esc(pub('designs', s.file_path))}" loading="lazy">
     <div class="sb"><b>${esc(s.title || 'Untitled')}</b><br>${s.is_late ? '<span class="pill late">Late</span>' : '<span class="pill ok">On time</span>'}
     <span class="small muted">${fmt(s.created_at)}</span><br>
     <button class="btn danger sm" style="margin-top:8px" data-act="delsub" data-id="${s.id}" data-path="${esc(s.file_path)}">Delete</button></div></div>`).join('')}</div>`
    : '<p class="muted">Nothing submitted yet.</p>'}`;
}
afterRender.brief = () => {
  const f = $('#file'); if (!f) return;
  S.pending = [];
  f.onchange = () => {
    const room = maxPer() - ($('.grid') ? $('.grid').children.length : 0);
    S.pending = [...f.files].filter(x => x.type.startsWith('image/') && x.size < 30e6).slice(0, Math.max(room, 0));
    $('#prev').innerHTML = S.pending.map(x => `<img src="${URL.createObjectURL(x)}">`).join('');
    $('#upbtn').disabled = !S.pending.length;
    $('#upbtn').textContent = S.pending.length ? `Submit ${S.pending.length} design${S.pending.length > 1 ? 's' : ''}` : 'Submit';
  };
};
async function doUpload(btn) {
  const link = $('#slink').value.trim(), title = $('#stitle').value.trim();
  if (link && !linkOk(link)) return setMsg('m', 'The link must start with http:// or https://');
  busy(btn, true, ' Uploading…'); let ok = 0, fail = '';
  for (const file of S.pending) {
    let path;
    try {
      const blob = await compress(file);
      path = `${uid()}/${S.briefId}/${crypto.randomUUID()}.jpg`;
      const up = await sb.storage.from('designs').upload(path, blob, { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      const ins = await sb.from('submissions').insert({ brief_id: S.briefId, file_path: path, title: title || null, link: link || null });
      if (ins.error) { await sb.storage.from('designs').remove([path]); throw ins.error; }
      ok++;
    } catch (e) { fail = e.message; break; }
  }
  busy(btn, false);
  if (ok) toast(`${ok} design${ok > 1 ? 's' : ''} submitted`);
  await render();
  if (fail) setMsg('m', fail);
}

async function vResults() {
  await loadSettings();
  const published = S.settings.scores_published === true;
  const [{ data: briefs }, { data: subs }, { data: res }] = await Promise.all([
    sb.from('briefs').select('id,day_no,title,category').order('day_no'),
    sb.from('submissions').select('*').order('created_at'), sb.rpc('my_results')]);
  if (!published) return `<h2>My results</h2><div class="msg info">Scores and feedback will appear here once the organizers publish them. You have submitted <b>${subs.length}</b> design${subs.length === 1 ? '' : 's'} so far.</div>`;
  let total = 0;
  const blocks = briefs.map(b => {
    const mine = subs.filter(s => s.brief_id === b.id); if (!mine.length) return '';
    const rows = mine.map(s => ({ s, r: (res || []).find(r => r.submission_id === s.id) }));
    const best = Math.max(0, ...rows.map(x => x.r ? Number(x.r.avg_total) : 0)); total += best;
    return `<h3 style="margin-top:22px">Day ${b.day_no} · ${esc(b.title)} <span class="pill dark">Counts: ${best} / 100</span></h3>
    <div class="grid">${rows.map(({ s, r }) => `<div class="sub"><img src="${esc(pub('designs', s.file_path))}" data-act="zoom" data-src="${esc(pub('designs', s.file_path))}">
      <div class="sb">${r ? `<div class="total">${r.avg_total}<small> / 100</small></div>${r.comments.map(c => `<p class="small">“${esc(c)}”</p>`).join('')}` : '<span class="muted">Not graded yet</span>'}
      ${s.is_late ? '<span class="pill late">Late</span>' : ''}</div></div>`).join('')}</div>`;
  }).join('');
  return `<h2>My results</h2><div class="card"><div class="total">${total.toFixed(1)}<small> / ${C.TOTAL_BRIEFS * 100} total</small></div>
  <p class="small muted">For each brief, your best design counts toward your total.</p></div>${blocks}`;
}

/* ------------------------------------------------------------ judge / admin: grading */
async function vGrade() {
  const G = S.grade;
  const briefs = (await sb.from('briefs').select('*').order('day_no')).data || [];
  if (!briefs.length) return '<h2>Grade designs</h2><div class="msg info">No briefs yet.</div>';
  if (!briefs.find(b => b.id === G.briefId)) G.briefId = (briefs.filter(b => b.published).slice(-1)[0] || briefs[0]).id;
  const [subs, myScores] = await Promise.all([
    fetchAll(() => sb.from('submissions').select('*').eq('brief_id', G.briefId).order('participant_code').order('created_at')),
    fetchAll(() => sb.from('scores').select('*').eq('judge_id', uid()))]);
  G.scores = {}; myScores.forEach(s => G.scores[s.submission_id] = s);
  G.all = subs;
  const graded = subs.filter(s => G.scores[s.id]).length;
  G.list = subs.filter(s => G.filter === 'all' || (G.filter === 'todo' && !G.scores[s.id]) || (G.filter === 'late' && s.is_late));
  return `<h2>Grade designs</h2>
  <div class="toolbar">
    <select data-change="gbrief">${briefs.map(b => `<option value="${b.id}" ${b.id === G.briefId ? 'selected' : ''}>Day ${b.day_no} · ${esc(b.category)} · ${esc(b.title)}</option>`).join('')}</select>
    <select data-change="gfilter"><option value="all" ${G.filter === 'all' ? 'selected' : ''}>All designs</option><option value="todo" ${G.filter === 'todo' ? 'selected' : ''}>Not graded by me</option><option value="late" ${G.filter === 'late' ? 'selected' : ''}>Late only</option></select>
    <span class="pill ok">${graded} / ${subs.length} graded by you</span>
  </div>
  <div class="bar" style="margin-bottom:18px"><i style="width:${subs.length ? graded / subs.length * 100 : 0}%"></i></div>
  ${G.list.length ? `<div class="grid">${G.list.map((s, i) => `<div class="sub ${G.scores[s.id] ? 'graded' : ''}">
    <img src="${esc(pub('designs', s.file_path))}" loading="lazy" data-act="grade" data-i="${i}">
    <div class="sb"><b>${esc(s.participant_code)}</b> ${s.is_late ? '<span class="pill late">Late</span>' : ''}<br>
    ${G.scores[s.id] ? `<span class="pill ok">You: ${G.scores[s.id].total}/100</span>` : '<span class="pill">Not graded</span>'}
    <button class="btn sm" style="float:right" data-act="grade" data-i="${i}">${G.scores[s.id] ? 'Edit' : 'Grade'}</button></div></div>`).join('')}</div>` : '<p class="muted">Nothing to show for this filter.</p>'}`;
}
function openGrade(i) {
  const G = S.grade; G.idx = i; const s = G.list[i]; if (!s) return closeModal();
  const sc = G.scores[s.id], url = pub('designs', s.file_path);
  openModal(`<div class="gradegrid">
    <div><img src="${esc(url)}" data-act="zoom" data-src="${esc(url)}">
      <p class="small muted" style="margin-top:8px">${esc(s.participant_code)} · ${fmt(s.created_at)} ${s.is_late ? '<span class="pill late">Late</span>' : ''}<br>${s.title ? '<b>' + esc(s.title) + '</b><br>' : ''}${linkOk(s.link) ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">Open attached link ↗</a>` : ''}</p></div>
    <div><h3>Score this design <span class="muted small">(${i + 1} of ${G.list.length})</span></h3>
      ${criteria().map(c => `<div class="crit"><div class="nm">${esc(c.label)} <span class="muted small">/ ${c.max}</span></div>
        <input type="range" min="0" max="${c.max}" value="${sc ? sc.marks[c.key] || 0 : 0}" data-sync="${c.key}">
        <input type="number" min="0" max="${c.max}" data-crit="${c.key}" data-max="${c.max}" value="${sc ? sc.marks[c.key] || 0 : 0}"></div>`).join('')}
      <div class="total" id="tot">0<small> / 100</small></div>
      <label>Comment for the participant <span class="muted small">(optional, shown when scores are published)</span></label>
      <textarea id="gcom">${esc(sc ? sc.comment : '')}</textarea>
      <div class="row" style="margin-top:14px"><button class="btn ghost" data-act="gprev" ${i === 0 ? 'disabled' : ''}>← Prev</button>
      <button class="btn" data-act="gsave" data-next="0">Save</button>
      <button class="btn navy" data-act="gsave" data-next="1">Save &amp; next →</button></div>
      <div id="m" class="msg hidden"></div></div></div>`);
  updateTotal();
}
function updateTotal() {
  const t = [...document.querySelectorAll('[data-crit]')].reduce((a, e) => a + (Number(e.value) || 0), 0);
  const el = $('#tot'); if (el) el.innerHTML = `${t}<small> / ${criteria().reduce((a, c) => a + Number(c.max), 0)}</small>`;
}
async function saveGrade(btn) {
  const G = S.grade, s = G.list[G.idx], marks = {};
  for (const e of document.querySelectorAll('[data-crit]')) {
    const v = Number(e.value), mx = Number(e.dataset.max);
    if (isNaN(v) || v < 0 || v > mx) return setMsg('m', `Marks must be between 0 and ${mx}.`);
    marks[e.dataset.crit] = v;
  }
  busy(btn, true);
  const { data, error } = await sb.from('scores').upsert(
    { submission_id: s.id, judge_id: uid(), marks, comment: $('#gcom').value.trim() || null },
    { onConflict: 'submission_id,judge_id' }).select().single();
  busy(btn, false);
  if (error) return setMsg('m', error.message);
  G.scores[s.id] = data; toast('Saved');
  if (btn.dataset.next === '1' && G.idx < G.list.length - 1) openGrade(G.idx + 1);
  else { closeModal(); render(); }
}

/* ------------------------------------------------------------ leaderboard */
async function vBoard() {
  const { data: rows, error } = await sb.rpc('leaderboard'); if (error) throw error;
  S.boardRows = rows;
  let progress = '';
  if (role() === 'admin') {
    const { data: staff } = await sb.from('profiles').select('*').in('role', ['judge', 'admin']);
    const tot = (await sb.from('submissions').select('id', { count: 'exact', head: true })).count || 0;
    const counts = await Promise.all(staff.map(j => sb.from('scores').select('id', { count: 'exact', head: true }).eq('judge_id', j.user_id)));
    progress = `<div class="card" style="margin-bottom:20px"><h3>Grading progress</h3><p class="small muted">${tot} designs submitted in total.</p>
      ${staff.map((j, i) => `<div class="crit"><div class="nm">${esc(j.display_name || j.role)} <span class="pill">${j.role}</span></div>
      <div class="bar" style="flex:2"><i style="width:${tot ? (counts[i].count || 0) / tot * 100 : 0}%"></i></div><b>${counts[i].count || 0}</b></div>`).join('')}</div>`;
  }
  const days = Array.from({ length: C.TOTAL_BRIEFS }, (_, i) => i + 1);
  return `<h2>Leaderboard</h2>${progress}
  <div class="toolbar"><button class="btn ghost sm" data-act="csv">Download CSV</button>
  <span class="small muted">Each design = average of judges · each brief counts the participant's best design · total = sum of all briefs.</span></div>
  ${rows.length ? `<div class="tw"><table><thead><tr><th>#</th><th>ID</th><th>Name</th>${days.map(d => `<th>D${d}</th>`).join('')}<th>Total</th><th>Late</th></tr></thead><tbody>
  ${rows.map((r, i) => `<tr class="${i === 0 ? 'rank1' : ''}"><td><b>${i + 1}</b></td><td>${esc(r.code)}</td><td>${esc(r.full_name || '—')}</td>
  ${days.map(d => `<td>${r.per_brief && r.per_brief[d] != null ? r.per_brief[d] : '·'}</td>`).join('')}<td><b>${r.total}</b></td><td>${r.late_count || ''}</td></tr>`).join('')}
  </tbody></table></div>` : '<p class="muted">No scores yet.</p>'}`;
}
function exportCsv() {
  const days = Array.from({ length: C.TOTAL_BRIEFS }, (_, i) => i + 1);
  const head = ['Rank', 'ID', 'Name', ...days.map(d => 'Day ' + d), 'Total', 'Late submissions'];
  const lines = S.boardRows.map((r, i) => [i + 1, r.code, r.full_name, ...days.map(d => r.per_brief && r.per_brief[d] != null ? r.per_brief[d] : ''), r.total, r.late_count].map(csvCell).join(','));
  download('idc-leaderboard.csv', [head.map(csvCell).join(','), ...lines].join('\n'));
}

/* ------------------------------------------------------------ admin: registrations */
async function vRequests() {
  const all = await fetchAll(() => sb.from('registrations').select('*').order('created_at', { ascending: false }));
  S.regs = all;
  const cnt = k => all.filter(r => r.status === k).length, q = S.reqSearch.toLowerCase();
  const rows = all.filter(r => (S.reqFilter === 'all' || r.status === S.reqFilter) &&
    (!q || (r.full_name + r.email + (r.participant_code || '')).toLowerCase().includes(q)));
  return `<h2>Registrations</h2>
  <div class="toolbar">
    <select data-change="rfilter">${[['pending', 'Pending (' + cnt('pending') + ')'], ['approved', 'Approved (' + cnt('approved') + ')'], ['rejected', 'Rejected (' + cnt('rejected') + ')'], ['all', 'All (' + all.length + ')']].map(([v, l]) => `<option value="${v}" ${S.reqFilter === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input id="rsearch" placeholder="Search name, email or ID" value="${esc(S.reqSearch)}">
    <button class="btn ghost sm" data-act="regcsv">Download CSV</button>
  </div>
  ${rows.length ? `<div class="tw"><table><thead><tr><th>Name</th><th>Contact</th><th>Payment note</th><th>Requested</th><th>Status</th><th></th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><b>${esc(r.full_name)}</b>${linkOk(r.portfolio) ? `<br><a class="small" href="${esc(r.portfolio)}" target="_blank" rel="noopener">Portfolio ↗</a>` : ''}</td>
  <td class="small">${esc(r.email)}<br>${esc(r.phone || '')}</td><td class="small">${esc(r.note || '')}</td><td class="small">${fmt(r.created_at)}</td>
  <td><span class="pill ${r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'bad' : 'late'}">${r.status}</span>${r.participant_code ? `<br><b>${esc(r.participant_code)}</b>` : ''}${r.activated ? '<br><span class="pill ok">Activated</span>' : ''}</td>
  <td style="white-space:nowrap">${r.status === 'pending' ? `<button class="btn sm" data-act="approve" data-id="${r.id}">Approve</button> <button class="btn danger sm" data-act="reject" data-id="${r.id}">Reject</button>`
    : r.status === 'approved' && !r.activated ? `<button class="btn sm" data-act="sendinfo" data-id="${r.id}">Send details</button> <button class="btn ghost sm" data-act="newcode" data-id="${r.id}">New code</button>`
    : r.activated ? `<button class="btn ghost sm" data-act="setpw" data-id="${r.id}">Reset password</button>` : ''}</td></tr>`).join('')}
  </tbody></table></div>` : '<p class="muted">Nothing here.</p>'}`;
}
function waMessage(r) {
  return `Hello ${r.full_name.split(' ')[0]}, your Infinidia Designers Contest registration is approved! 🎉\n\nParticipant ID: ${r.participant_code}\nActivation code: ${r.activation_code}\n\nGo to ${portalUrl()} , open the "Activate" tab and enter your ID, the email you registered with (${r.email}) and this code, then choose a password.\n\nAfter that, sign in with your ID and password. Good luck!`;
}
function showSend(r) {
  let ph = (r.phone || '').replace(/\D/g, ''); if (ph.startsWith('0')) ph = '234' + ph.slice(1);
  const msg = waMessage(r); S.lastMsg = msg;
  openModal(`<h3>Send details to ${esc(r.full_name)}</h3>
    <p class="small muted">ID <b>${esc(r.participant_code)}</b> · Code <b>${esc(r.activation_code)}</b></p><pre class="wa">${esc(msg)}</pre>
    <div class="row"><a class="btn" target="_blank" rel="noopener" href="https://wa.me/${ph}?text=${encodeURIComponent(msg)}">Open WhatsApp</a>
    <button class="btn ghost" data-act="copymsg">Copy message</button></div>`, true);
}
async function adminRegAction(act, el) {
  const id = el.dataset.id;
  try {
    if (act === 'approve') {
      busy(el, true); const { error } = await sb.rpc('admin_approve', { p_id: id }); if (error) throw error;
      const fresh = (await sb.from('registrations').select('*').eq('id', id).single()).data;
      await render(); showSend(fresh);
    } else if (act === 'reject') {
      if (!confirm('Reject this request?')) return;
      const { error } = await sb.rpc('admin_reject', { p_id: id }); if (error) throw error; await render();
    } else if (act === 'newcode') {
      const { error } = await sb.rpc('admin_new_activation', { p_id: id }); if (error) throw error;
      const fresh = (await sb.from('registrations').select('*').eq('id', id).single()).data; await render(); showSend(fresh);
    } else if (act === 'sendinfo') showSend(S.regs.find(r => r.id === id));
    else if (act === 'setpw') {
      const pw = prompt('New password for this participant (min 8 characters). Send it to them on WhatsApp:'); if (!pw) return;
      const { error } = await sb.rpc('admin_set_password', { p_id: id, p_password: pw }); if (error) throw error; toast('Password updated');
    }
  } catch (e) { busy(el, false); alert(e.message); }
}

/* ------------------------------------------------------------ admin: briefs */
async function vABriefs() {
  const briefs = (await sb.from('briefs').select('*').order('day_no')).data || [];
  S.abriefs = briefs;
  return `<h2>Manage briefs</h2><p class="muted small">Upload each day's brief flyer, set its category and deadline, then tick <b>Published</b> to release it to participants.</p>
  <div class="toolbar"><button class="btn" data-act="newbrief">+ New brief</button></div>
  <div class="grid">${briefs.map(b => `<div class="bcard" data-act="editbrief" data-id="${b.id}">
    <div class="thumb" style="background-image:url('${esc(pub('flyers', b.flyer_path))}')">${b.flyer_path ? '' : 'No flyer'}</div>
    <div class="bbody"><div class="day">Day ${b.day_no} · ${esc(b.category)}</div><h3>${esc(b.title)}</h3>
    <p class="small muted">Opens ${fmt(b.opens_at)}<br>Due ${fmt(b.deadline)}</p>
    <span class="pill ${b.published ? 'ok' : 'late'}">${b.published ? 'Published' : 'Draft'}</span></div></div>`).join('') || '<p class="muted">No briefs yet.</p>'}</div>`;
}
function briefForm(b) {
  const used = (S.abriefs || []).map(x => x.day_no);
  const dl = b ? b.deadline : new Date(Date.now() + 864e5).setHours(23, 59, 0, 0);
  openModal(`<h3>${b ? 'Edit' : 'New'} brief</h3>
  <form data-form="brief" data-id="${b ? b.id : ''}">
    <div class="row"><div><label>Day (1–10)</label><select name="day_no">${Array.from({ length: C.TOTAL_BRIEFS }, (_, i) => i + 1).map(d => `<option value="${d}" ${b && b.day_no === d ? 'selected' : ''} ${!b && used.includes(d) ? 'disabled' : ''}>Day ${d}${!b && used.includes(d) ? ' (taken)' : ''}</option>`).join('')}</select></div>
    <div><label>Category</label><input name="category" list="cats" value="${esc(b ? b.category : '')}" required placeholder="Flyer, Campaign…">
    <datalist id="cats">${['Flyer', 'Campaign', 'Logo', 'Social media', 'Poster', 'Packaging', 'Branding', 'Brochure', 'Billboard', 'Motion'].map(c => `<option>${c}</option>`).join('')}</datalist></div></div>
    <label>Title</label><input name="title" value="${esc(b ? b.title : '')}" required>
    <label>Instructions / description</label><textarea name="description">${esc(b ? b.description || '' : '')}</textarea>
    <label>Brief flyer image ${b && b.flyer_path ? '<span class="muted small">(leave empty to keep current)</span>' : ''}</label><input name="flyer" type="file" accept="image/*">
    <div class="row"><div><label>Opens at</label><input name="opens_at" type="datetime-local" value="${toLocalInput(b ? b.opens_at : Date.now())}" required></div>
    <div><label>Deadline</label><input name="deadline" type="datetime-local" value="${toLocalInput(dl)}" required></div></div>
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="published" style="width:auto" ${b && b.published ? 'checked' : ''}> Published (visible to participants once it opens)</label>
    <div class="row" style="margin-top:16px"><button class="btn">Save brief</button>${b ? `<button type="button" class="btn danger" data-act="delbrief" data-id="${b.id}">Delete</button>` : ''}</div>
    <div id="m" class="msg hidden"></div>
  </form>`, true);
}

/* ------------------------------------------------------------ admin: settings */
async function vSettings() {
  await loadSettings();
  const c = criteria();
  return `<h2>Settings</h2><div class="card" style="max-width:640px"><form data-form="settings">
    <h3>Scoring criteria</h3><p class="small muted">Keep the marks adding up to 100. Avoid changing these after judging has started.</p>
    <div id="crits">${c.map(critRow).join('')}</div>
    <button type="button" class="btn ghost sm" data-act="addcrit">+ Add criterion</button>
    <h3 style="margin-top:24px">Rules</h3>
    <label>Maximum designs per participant per brief</label><input name="max" type="number" min="1" max="10" value="${maxPer()}">
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="pub" style="width:auto" ${S.settings.scores_published === true ? 'checked' : ''}> Publish scores &amp; feedback to participants</label>
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="lb" style="width:auto" ${S.settings.leaderboard_public === true ? 'checked' : ''}> Show the leaderboard (with names) to participants</label>
    <button class="btn block">Save settings</button><div id="m" class="msg hidden"></div></form></div>`;
}
const critRow = c => `<div class="crit" data-key="${esc(c.key || '')}"><input class="cl" placeholder="Criterion name" value="${esc(c.label || '')}"><input class="cm" type="number" min="1" max="100" value="${c.max || 10}" style="width:90px"><button type="button" class="btn danger sm" data-act="rmcrit">✕</button></div>`;

/* ------------------------------------------------------------ events */
const A = {
  tab: el => { S.tab = el.dataset.t; render(); },
  authtab: el => { S.authTab = el.dataset.t; render(); },
  signout: async () => { await sb.auth.signOut(); S.session = null; S.profile = null; render(); },
  chpw: async () => {
    const pw = prompt('New password (min 8 characters):'); if (!pw) return;
    if (pw.length < 8) return alert('Too short.');
    const { error } = await sb.auth.updateUser({ password: pw }); toast(error ? error.message : 'Password changed');
  },
  closeModal, zoom: el => lightbox(el.dataset.src),
  openbrief: el => { S.briefId = el.dataset.id; S.tab = 'brief'; render(); },
  pick: () => $('#file').click(),
  upload: el => doUpload(el),
  delsub: async el => {
    if (!confirm('Delete this design?')) return;
    const { data, error } = await sb.from('submissions').delete().eq('id', el.dataset.id).select();
    if (error || !data.length) return alert(error ? error.message : 'This design has already been graded and cannot be deleted.');
    await sb.storage.from('designs').remove([el.dataset.path]); render();
  },
  grade: el => openGrade(Number(el.dataset.i)),
  gprev: () => openGrade(S.grade.idx - 1),
  gsave: el => saveGrade(el),
  csv: exportCsv,
  regcsv: () => {
    const h = ['Name', 'Email', 'Phone', 'Status', 'ID', 'Activated', 'Requested'];
    download('idc-registrations.csv', [h.map(csvCell).join(','), ...S.regs.map(r => [r.full_name, r.email, r.phone, r.status, r.participant_code, r.activated, r.created_at].map(csvCell).join(','))].join('\n'));
  },
  approve: el => adminRegAction('approve', el), reject: el => adminRegAction('reject', el),
  newcode: el => adminRegAction('newcode', el), sendinfo: el => adminRegAction('sendinfo', el), setpw: el => adminRegAction('setpw', el),
  copymsg: async () => { try { await navigator.clipboard.writeText(S.lastMsg); toast('Copied'); } catch { alert('Copy failed, select the text manually.'); } },
  newbrief: () => briefForm(null),
  editbrief: el => briefForm(S.abriefs.find(b => b.id === el.dataset.id)),
  delbrief: async el => {
    if (!confirm('Delete this brief AND all designs submitted to it? This cannot be undone.')) return;
    const { error } = await sb.from('briefs').delete().eq('id', el.dataset.id); if (error) return alert(error.message);
    closeModal(); render();
  },
  addcrit: () => $('#crits').insertAdjacentHTML('beforeend', critRow({})),
  rmcrit: el => el.closest('.crit').remove()
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  if (el.tagName === 'A') e.preventDefault();
  if (A[el.dataset.act]) A[el.dataset.act](el, e);
});
document.addEventListener('change', e => {
  const k = e.target.dataset.change;
  if (k === 'gbrief') { S.grade.briefId = e.target.value; render(); }
  if (k === 'gfilter') { S.grade.filter = e.target.value; render(); }
  if (k === 'rfilter') { S.reqFilter = e.target.value; render(); }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.sync) { const n = document.querySelector(`[data-crit="${t.dataset.sync}"]`); n.value = t.value; updateTotal(); }
  if (t.dataset.crit) { const r = document.querySelector(`[data-sync="${t.dataset.crit}"]`); if (r) r.value = t.value; updateTotal(); }
  if (t.id === 'rsearch') { S.reqSearch = t.value; clearTimeout(S._rs); S._rs = setTimeout(async () => { const pos = t.selectionStart; await render(); const n = $('#rsearch'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 350); }
});

const F = {
  async signin(f, btn) {
    const id = f.id.value.trim();
    const { data: email } = await sb.rpc('login_email_for', { p_identifier: id });
    if (!email) throw new Error('Invalid ID or password.');
    await loginWith(email, f.pw.value); render();
  },
  async activate(f, btn) {
    if (f.pw.value !== f.pw2.value) throw new Error('Passwords do not match.');
    const { data: email, error } = await sb.rpc('activation_prepare', { p_code: f.id.value, p_email: f.email.value, p_activation: f.code.value });
    if (error) throw error;
    let su = await sb.auth.signUp({ email, password: f.pw.value });
    if (su.error && /already/i.test(su.error.message)) {
      // an earlier attempt created the login but did not finish: resume it if the password matches
      const si = await sb.auth.signInWithPassword({ email, password: f.pw.value });
      if (si.error) throw new Error('This activation was started before. Use the same password you chose the first time, or ask the organizers to tap "New code" for you, then try again.');
      su = si;
    } else if (su.error) throw su.error;
    if (!su.data.session) { const si = await sb.auth.signInWithPassword({ email, password: f.pw.value }); if (si.error) throw new Error('Account created, but sign-in failed. Ask the organizer to turn off "Confirm email" in Supabase.'); }
    const { error: e2 } = await sb.rpc('activation_complete', { p_code: f.id.value, p_activation: f.code.value });
    if (e2) throw e2;
    const { data } = await sb.auth.getSession(); S.session = data.session; await loadProfile(); render();
  },
  async request(f, btn) {
    const { error } = await sb.rpc('request_access', { p_name: f.name.value, p_email: f.email.value, p_phone: f.phone.value, p_portfolio: '', p_note: f.note.value });
    if (error) throw error;
    f.reset(); setMsg('m', 'Request received! We will approve it and message you on WhatsApp with your Participant ID and activation code.', 'ok');
  },
  async brief(f, btn) {
    const id = f.dataset.id, v = n => f[n].value;
    const row = { day_no: Number(v('day_no')), category: v('category').trim(), title: v('title').trim(), description: v('description').trim() || null,
      opens_at: new Date(v('opens_at')).toISOString(), deadline: new Date(v('deadline')).toISOString(), published: f.published.checked };
    if (new Date(row.deadline) <= new Date(row.opens_at)) throw new Error('Deadline must be after the opening time.');
    const file = f.flyer.files[0];
    if (file) {
      const blob = await compress(file, 1600, 700 * 1024), path = `day${row.day_no}-${crypto.randomUUID()}.jpg`;
      const up = await sb.storage.from('flyers').upload(path, blob, { contentType: 'image/jpeg' }); if (up.error) throw up.error;
      row.flyer_path = path;
    }
    const q = id ? sb.from('briefs').update(row).eq('id', id) : sb.from('briefs').insert(row);
    const { error } = await q;
    if (error) throw new Error(/duplicate|unique/i.test(error.message) ? `Day ${row.day_no} already has a brief.` : error.message);
    closeModal(); toast('Brief saved'); render();
  },
  async settings(f, btn) {
    const rows = [...document.querySelectorAll('#crits .crit')].map(r => {
      const label = $('.cl', r).value.trim(), max = Number($('.cm', r).value);
      const key = r.dataset.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'c' + Math.random().toString(36).slice(2, 6);
      return { key, label, max };
    }).filter(r => r.label);
    if (!rows.length) throw new Error('Add at least one criterion.');
    const sum = rows.reduce((a, r) => a + r.max, 0);
    if (sum !== 100 && !confirm(`Your marks add up to ${sum}, not 100. Save anyway?`)) return;
    const up = [{ key: 'criteria', value: rows }, { key: 'scores_published', value: f.pub.checked }, { key: 'leaderboard_public', value: f.lb.checked }, { key: 'max_per_brief', value: Number(f.max.value) || 6 }];
    const { error } = await sb.from('settings').upsert(up); if (error) throw error;
    await loadSettings(); setMsg('m', 'Settings saved.', 'ok');
  }
};
document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault();
  const btn = f.querySelector('button:not([type=button])');
  setMsg('m', ''); busy(btn, true);
  try { await F[f.dataset.form](f, btn); }
  catch (err) { setMsg('m', err.message || String(err)); }
  finally { if (document.body.contains(btn)) busy(btn, false); }
});

boot();
})();
