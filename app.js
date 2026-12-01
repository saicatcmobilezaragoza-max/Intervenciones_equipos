const SUPABASE_URL = 'https://hmnfmokqihosonnyhipk.supabase.co';
const SUPABASE_KEY = 'sb_publishable_gb5HDXCWyo4MD0ipTRiTiA_jdWFX8AR';
const BUCKET = 'fotos-intervenciones';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const $ = id => document.getElementById(id);
let user = null, items = [];

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

function today() { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function show(logged) {
  $('login').classList.toggle('hidden', logged);
  $('app').classList.toggle('hidden', !logged);
  $('salir').classList.toggle('hidden', !logged);
}

async function init() {
  const { data } = await sb.auth.getSession();
  user = data.session?.user ?? null;
  show(!!user);
  if (user) { $('fecha').value = today(); }
  sb.auth.onAuthStateChange((_e, s) => { user = s?.user ?? null; show(!!user); });
}

$('fLogin').addEventListener('submit', async e => {
  e.preventDefault();
  $('loginMsg').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pass').value });
  if (error) { $('loginMsg').textContent = 'Email o contraseña incorrectos.'; return; }
  $('fecha').value = today();
});
$('salir').addEventListener('click', () => sb.auth.signOut());

function tab(n) {
  $('tNueva').classList.toggle('on', n === 'n'); $('tLista').classList.toggle('on', n === 'l');
  $('fNueva').classList.toggle('hidden', n !== 'n'); $('vLista').classList.toggle('hidden', n !== 'l');
  if (n === 'l') cargar();
}
$('tNueva').onclick = () => tab('n');
$('tLista').onclick = () => tab('l');

// Reduce fotos antes de subirlas (máx 1600px, JPEG 0.8)
async function comprimir(file) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
  } catch { return file; }
}

$('fotos').addEventListener('change', () => {
  $('prev').innerHTML = '';
  [...$('fotos').files].forEach(f => { const i = new Image(); i.src = URL.createObjectURL(f); $('prev').appendChild(i); });
});

$('fNueva').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('msg'), btn = $('guardar');
  msg.className = 'msg'; msg.textContent = 'Guardando…'; btn.disabled = true;
  try {
    const paths = [];
    for (const f of $('fotos').files) {
      const blob = await comprimir(f);
      const path = `${user.id}/${crypto.randomUUID()}.jpg`;
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' });
      if (error) throw error;
      paths.push(path);
    }
    const { error } = await sb.from('intervenciones').insert({
      fecha: $('fecha').value, ot: +$('ot').value, ubicacion: $('ubicacion').value.trim(),
      tipo_equipo: $('tipo').value, n_activo: +$('activo').value,
      descripcion_averia: $('averia').value.trim(), reparacion: $('reparacion').value.trim() || null,
      estado: $('estado').value, observaciones: $('obs').value.trim() || null, fotos: paths
    });
    if (error) throw error;
    $('fNueva').reset(); $('prev').innerHTML = ''; $('fecha').value = today();
    msg.className = 'msg okk'; msg.textContent = 'Intervención guardada ✔';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = 'Error: ' + (err.message || err);
  } finally { btn.disabled = false; }
});

async function cargar() {
  $('lista').innerHTML = '<p>Cargando…</p>';
  const { data, error } = await sb.from('intervenciones').select('*').order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(200);
  if (error) { $('lista').innerHTML = `<p class="err">${esc(error.message)}</p>`; return; }
  items = data; pintar();
}

async function pintar() {
  const q = $('filtro').value.trim().toLowerCase();
  const vis = items.filter(i => !q || [i.ot, i.ubicacion, i.n_activo, i.tipo_equipo, i.descripcion_averia].join(' ').toLowerCase().includes(q));
  if (!vis.length) { $('lista').innerHTML = '<p>No hay intervenciones.</p>'; return; }
  $('lista').innerHTML = vis.map(i => `
    <div class="card item" data-id="${i.id}">
      <h3>OT ${esc(i.ot)} · ${esc(i.tipo_equipo)} <span class="badge ${esc(i.estado)}">${esc(i.estado)}</span></h3>
      <div class="meta">${esc(i.fecha)} · ${esc(i.ubicacion)} · Activo ${esc(i.n_activo)}</div>
      <p><b>Avería:</b> ${esc(i.descripcion_averia)}</p>
      ${i.reparacion ? `<p><b>Reparación:</b> ${esc(i.reparacion)}</p>` : ''}
      ${i.observaciones ? `<p><b>Obs.:</b> ${esc(i.observaciones)}</p>` : ''}
      <div class="thumbs" data-fotos='${esc(JSON.stringify(i.fotos || []))}'></div>
      <button class="del">Eliminar</button>
    </div>`).join('');
  for (const box of document.querySelectorAll('.thumbs')) {
    const paths = JSON.parse(box.dataset.fotos);
    if (!paths.length) continue;
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    (data || []).forEach(d => { if (!d.signedUrl) return; const im = new Image(); im.src = d.signedUrl; im.onclick = () => window.open(d.signedUrl); box.appendChild(im); });
  }
}
$('filtro').addEventListener('input', pintar);
$('lista').addEventListener('click', async e => {
  if (!e.target.classList.contains('del')) return;
  const card = e.target.closest('.item');
  if (!confirm('¿Eliminar esta intervención?')) return;
  const it = items.find(x => x.id === card.dataset.id);
  if (it?.fotos?.length) await sb.storage.from(BUCKET).remove(it.fotos);
  const { error } = await sb.from('intervenciones').delete().eq('id', card.dataset.id);
  if (error) return alert(error.message);
  items = items.filter(x => x.id !== card.dataset.id); pintar();
});

init();
