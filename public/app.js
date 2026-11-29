(() => {
  const $ = id => document.getElementById(id);
  const state = { items: [], cursor: null, loading: false, query: '' };
  const fmtBytes = n => { let x = Number(n) || 0, u = ['B','KB','MB','GB','TB'], i = 0; while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; } return `${x.toFixed(i ? 1 : 0)} ${u[i]}`; };
  const fmtDate = n => n ? new Date(n).toLocaleString('th-TH') : 'ไม่ทราบวันที่';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function api(path, options = {}) {
    const response = await fetch(path, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) } });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('application/json') ? await response.json().catch(() => ({})) : null;
    if (response.status === 401) { showLogin(); throw new Error(data?.error || 'กรุณาเข้าสู่ระบบ'); }
    if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
    return data;
  }
  function showLogin() { $('loginView').classList.remove('hidden'); $('appView').classList.add('hidden'); }
  function showApp() { $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden'); }
  async function session() {
    try { await api('/api/session'); showApp(); await load(true); }
    catch { showLogin(); }
  }
  async function load(reset = false) {
    if (state.loading) return;
    state.loading = true; $('status').classList.remove('hidden'); $('status').textContent = 'กำลังโหลดภาพ…'; $('more').disabled = true;
    if (reset) { state.items = []; state.cursor = null; }
    try {
      const q = new URLSearchParams({ limit: '60', ...(state.cursor ? { cursor: state.cursor } : {}) });
      const data = await api('/api/images?' + q);
      state.items.push(...(data.items || [])); state.cursor = data.cursor || null;
      draw(); $('status').classList.toggle('hidden', state.items.length > 0); $('status').textContent = state.items.length ? '' : 'ยังไม่มีภาพที่เก็บถาวร';
      $('more').classList.toggle('hidden', !state.cursor);
    } catch (e) { $('status').textContent = e.message; }
    finally { state.loading = false; $('more').disabled = false; }
  }
  function draw() {
    const query = state.query.toLowerCase();
    const shown = state.items.filter(x => [x.name,x.prompt,x.model,x.provider].join(' ').toLowerCase().includes(query));
    $('count').textContent = state.items.length.toLocaleString('th-TH');
    $('bytes').textContent = fmtBytes(state.items.reduce((n,x) => n + (Number(x.sizeBytes) || 0), 0));
    $('empty').classList.toggle('hidden', shown.length > 0 || state.items.length === 0 && !!state.cursor);
    $('grid').innerHTML = shown.map(item => `<article class="card"><img class="thumb" loading="lazy" src="/api/images/${encodeURIComponent(item.id)}/file" data-view="${esc(item.id)}" alt="${esc(item.name)}"><div class="info"><div class="name">${esc(item.name)}</div><div class="meta"><span>${fmtBytes(item.sizeBytes)}</span><span>·</span><span>${fmtDate(item.createdAt)}</span></div><div class="meta">${esc([item.provider,item.model].filter(Boolean).join(' · '))}</div>${item.prompt ? `<div class="prompt" title="${esc(item.prompt)}">${esc(item.prompt)}</div>` : ''}</div><div class="card-actions"><a href="/api/images/${encodeURIComponent(item.id)}/file?download=1"><button type="button">ดาวน์โหลด</button></a><button class="delete" type="button" data-delete="${esc(item.id)}">ลบถาวร</button></div></article>`).join('');
  }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault(); $('loginButton').disabled = true; $('loginError').textContent = '';
    try { await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('password').value }) }); $('password').value = ''; showApp(); await load(true); }
    catch (error) { $('loginError').textContent = error.message; }
    finally { $('loginButton').disabled = false; }
  });
  $('logout').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); showLogin(); };
  $('refresh').onclick = () => load(true);
  $('more').onclick = () => load(false);
  $('search').oninput = () => { state.query = $('search').value; draw(); };
  $('grid').onclick = async e => {
    const image = e.target.closest('[data-view]');
    if (image) { $('viewerImage').src = `/api/images/${encodeURIComponent(image.dataset.view)}/file`; $('viewer').classList.add('on'); return; }
    const del = e.target.closest('[data-delete]');
    if (del && confirm('ลบภาพนี้ออกจากคลังถาวร? การลบนี้ไม่สามารถกู้คืนได้')) {
      del.disabled = true;
      try { await api(`/api/images/${encodeURIComponent(del.dataset.delete)}`, { method: 'DELETE' }); state.items = state.items.filter(x => x.id !== del.dataset.delete); draw(); }
      catch (error) { alert(error.message); del.disabled = false; }
    }
  };
  $('closeViewer').onclick = () => $('viewer').classList.remove('on');
  $('viewer').onclick = e => { if (e.target === $('viewer')) $('viewer').classList.remove('on'); };
  session();
})();
