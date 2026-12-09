const SUPABASE_URL = 'https://hmnfmokqihosonnyhipk.supabase.co';
const SUPABASE_KEY = 'sb_publishable_gb5HDXCWyo4MD0ipTRiTiA_jdWFX8AR';
const BUCKET = 'fotos-intervenciones';
const TIPOS_INICIALES = ['Autocompactador', 'Estático', 'Volteador', 'Cinta', 'Prensa contínua', 'Prensa Vertical', 'Chafacajas', 'Compactador tornillo'];
// Sin bloqueo entre pestañas (navigator.locks): en móvil, tras usar la cámara o cambiar de app, ese bloqueo
// puede quedarse atascado y dejar todas las peticiones «Guardando…» para siempre.
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { lock: async (_nombre, _espera, fn) => await fn() } });

// Si una operación no responde, se corta con un error visible en vez de quedarse colgada
const conTimeout = (p, ms = 40000) => Promise.race([p, new Promise((_, rej) =>
  setTimeout(() => rej(new Error('Sin respuesta del servidor. Revisa la conexión y comprueba en la lista si se guardó antes de reintentar.')), ms))]);
const $ = id => document.getElementById(id);
let user = null, tipos = [], equipos = [], items = [], resultados = [], pendientes = [];

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

function today() { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const norm = s => String(s ?? '').trim().toLowerCase();

/* ---------- Sesión y navegación ---------- */
function showLogged(logged) {
  $('login').classList.toggle('hidden', logged);
  $('app').classList.toggle('hidden', !logged);
  $('salir').classList.toggle('hidden', !logged);
  if (!logged) $('bInicio').classList.add('hidden');
}

const VISTAS = { inicio: 'vInicio', interv: 'vInterv', buscar: 'vBuscar', lista: 'vLista', equipos: 'vEquipos' };
function go(v) {
  if (v !== 'equipos' && v !== 'interv') origenInterv = false;
  if (v !== 'interv' && v !== 'equipos' && editandoInt) salirEdicion();
  for (const [k, id] of Object.entries(VISTAS)) $(id).classList.toggle('hidden', k !== v);
  $('bInicio').classList.toggle('hidden', v === 'inicio');
  if (v === 'inicio') cargarPendientes();
  if (v === 'interv') { if (!$('fecha').value) $('fecha').value = today(); }
  if (v === 'lista') cargarHistorial();
  if (v === 'equipos') { cerrarFormEquipo(); cargarEquipos(); }
  window.scrollTo(0, 0);
}
document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
$('bInicio').addEventListener('click', () => go('inicio'));

async function iniciar() {
  const { data } = await sb.auth.getSession();
  user = data.session?.user ?? null;
  showLogged(!!user);
  if (user) { await cargarTipos(); await cargarEquipos(true); go('inicio'); }
  sb.auth.onAuthStateChange((ev, s) => {
    const nuevo = s?.user ?? null;
    const cambio = (nuevo?.id ?? null) !== (user?.id ?? null);
    user = nuevo; showLogged(!!user);
    // Fuera del callback: llamar a Supabase aquí dentro puede bloquear la sesión
    if (user && cambio && ev === 'SIGNED_IN') setTimeout(async () => { await cargarTipos(); await cargarEquipos(true); go('inicio'); }, 0);
  });
}

$('fLogin').addEventListener('submit', async e => {
  e.preventDefault();
  $('loginMsg').textContent = '';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('pass').value });
  if (error) $('loginMsg').textContent = 'Email o contraseña incorrectos.';
});
$('salir').addEventListener('click', () => sb.auth.signOut());

/* ---------- Tipos de equipo (alimentan todas las ventanas) ---------- */
async function cargarTipos() {
  let { data, error } = await sb.from('tipos_equipo').select('nombre').order('nombre');
  if (error) { console.error(error); return; }
  if (!data.length) {
    await sb.from('tipos_equipo').upsert(TIPOS_INICIALES.map(nombre => ({ nombre })), { onConflict: 'user_id,nombre', ignoreDuplicates: true });
    ({ data } = await sb.from('tipos_equipo').select('nombre').order('nombre'));
  }
  tipos = data.map(t => t.nombre);
  poblarTipos();
}

function opciones(primera, extra) {
  return `<option value="">${primera}</option>` + tipos.map(t => `<option>${esc(t)}</option>`).join('') + (extra || '');
}
function poblarTipos() {
  const defs = [['tipo', 'Selecciona…'], ['bTipo', 'Todos'], ['hTipo', 'Todos los tipos'], ['eFiltroTipo', 'Todos los tipos'], ['eTipo', 'Selecciona…', '<option value="__nuevo__">＋ Nuevo tipo…</option>']];
  for (const [id, primera, extra] of defs) {
    const sel = $(id), v = sel.value;
    sel.innerHTML = opciones(primera, extra);
    if (v && [...sel.options].some(o => o.value === v || o.text === v)) sel.value = v;
  }
}

let tipoPrevio = '';
$('eTipo').addEventListener('focus', () => { tipoPrevio = $('eTipo').value; });
$('eTipo').addEventListener('change', async () => {
  if ($('eTipo').value !== '__nuevo__') return;
  const nombre = (prompt('Nombre del nuevo tipo de equipo:') || '').trim();
  if (!nombre) { $('eTipo').value = tipoPrevio; return; }
  const existente = tipos.find(t => norm(t) === norm(nombre));
  if (!existente) {
    const { error } = await sb.from('tipos_equipo').insert({ nombre });
    if (error) { alert('No se pudo crear el tipo: ' + error.message); $('eTipo').value = tipoPrevio; return; }
    await cargarTipos();
  }
  $('eTipo').value = existente || nombre;
});

/* ---------- Fotos ---------- */
const MAX_BYTES = 250 * 1024;            // objetivo por foto
const PASOS = [[1280, 0.72], [1280, 0.6], [1024, 0.55], [800, 0.5]];
async function comprimir(file) {
  try {
    const bmp = await createImageBitmap(file);
    let mejor = null;
    for (const [dim, q] of PASOS) {
      const k = Math.min(1, dim / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
      if (!mejor || blob.size < mejor.size) mejor = blob;
      if (blob.size <= MAX_BYTES) break;
    }
    return mejor.size < file.size ? mejor : file;
  } catch { return file; }
}
async function subirFotos(files, carpeta, yaComprimidas) {
  const paths = [];
  for (const f of files) {
    const blob = yaComprimidas ? f : await comprimir(f);
    const path = `${user.id}/${carpeta}${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' });
    if (error) throw error;
    paths.push(path);
  }
  return paths;
}
function previsualizar(input, cont) {
  cont.innerHTML = '';
  [...input.files].forEach(f => { const i = new Image(); i.src = URL.createObjectURL(f); cont.appendChild(i); });
}
async function cargarMiniaturas(cont) {
  for (const box of cont.querySelectorAll('.thumbs')) {
    const paths = JSON.parse(box.dataset.fotos || '[]');
    if (!paths.length) continue;
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    (data || []).forEach(d => { if (!d.signedUrl) return; const im = new Image(); im.src = d.signedUrl; im.onclick = () => window.open(d.signedUrl); box.appendChild(im); });
  }
}
const thumbs = fotos => `<div class="thumbs" data-fotos='${esc(JSON.stringify(fotos || []))}'></div>`;

/* ---------- Intervención ---------- */

function buscarEquipo(activo) { return equipos.find(e => norm(e.n_activo) === norm(activo)); }
function actualizarActivo(sinAutorrelleno) {
  const valor = $('activo').value.trim(), eq = buscarEquipo(valor), info = $('activoInfo');
  $('altaEquipo').classList.toggle('hidden', !valor || !!eq);
  if (!valor) { info.className = 'msg'; info.textContent = ''; return; }
  if (eq) {
    if (sinAutorrelleno !== true) {
      $('tipo').value = eq.tipo_equipo;
      if (eq.ubicacion_actual) $('ubicacion').value = eq.ubicacion_actual;
    }
    info.className = 'msg okk'; info.textContent = `Equipo registrado: ${eq.tipo_equipo}${eq.marca ? ' · ' + eq.marca : ''}${eq.modelo ? ' ' + eq.modelo : ''}`;
  } else { info.className = 'msg'; info.textContent = 'Equipo no registrado.'; }
}
$('activo').addEventListener('input', () => actualizarActivo());

// "Dar de alta": abre la ficha de equipo con los datos ya escritos y, al terminar, vuelve a la intervención
let origenInterv = false;
function volverAIntervencion() { origenInterv = false; go('interv'); actualizarActivo(true); }
$('altaEquipo').addEventListener('click', () => {
  const pre = { n_activo: $('activo').value.trim(), tipo_equipo: $('tipo').value, ubicacion: $('ubicacion').value.trim() };
  go('equipos'); abrirFormEquipo(null, pre); origenInterv = true;
});

// Fotos de la intervención: se acumulan y se reducen al elegirlas (igual que en Equipos)
function acumulador(input, prev, info, existentes) {
  const lista = [];
  const pintar = () => {
    prev.innerHTML = '';
    lista.forEach((f, idx) => {
      const w = document.createElement('div'); w.className = 'ph';
      w.innerHTML = `<img src="${f.url}"><button type="button" title="Quitar">✕</button>`;
      w.querySelector('button').onclick = () => { URL.revokeObjectURL(f.url); lista.splice(idx, 1); pintar(); };
      prev.appendChild(w);
    });
    info.className = 'msg';
    info.textContent = lista.length ? `${lista.length} foto(s) nueva(s) · ${kb(lista.reduce((s, f) => s + f.blob.size, 0))} en total (reducidas)` : '';
  };
  for (const inp of [].concat(input)) inp.addEventListener('change', async () => {
    const files = [...inp.files]; inp.value = '';
    for (const file of files) {
      if (existentes() + lista.length >= MAX_FOTOS) { info.className = 'msg err'; info.textContent = `Máximo ${MAX_FOTOS} fotos.`; break; }
      info.className = 'msg'; info.textContent = 'Reduciendo fotos…';
      const blob = await comprimir(file);
      lista.push({ blob, url: URL.createObjectURL(blob) });
      pintar();
    }
  });
  return { lista, pintar, limpiar() { lista.forEach(f => URL.revokeObjectURL(f.url)); lista.length = 0; pintar(); } };
}
let editandoInt = null, fotosInt = [], fotosIntQuitadas = [], origenEdicion = 'inicio';
const acInt = acumulador([$('fotos'), $('camFotos')], $('prev'), $('iFotosInfo'), () => fotosInt.length);

async function pintarFotosInt() {
  const c = $('iFotosActuales'); c.innerHTML = '';
  if (!fotosInt.length) return;
  const { data } = await sb.storage.from(BUCKET).createSignedUrls(fotosInt, 3600);
  (data || []).forEach(d => {
    if (!d.signedUrl) return;
    const w = document.createElement('div'); w.className = 'ph';
    w.innerHTML = `<img src="${d.signedUrl}"><button type="button" title="Quitar">✕</button>`;
    w.querySelector('button').onclick = () => { fotosInt = fotosInt.filter(p => p !== d.path); fotosIntQuitadas.push(d.path); pintarFotosInt(); };
    c.appendChild(w);
  });
}

// Sale del modo edición y deja el formulario limpio para una intervención nueva
function salirEdicion() {
  editandoInt = null; fotosInt = []; fotosIntQuitadas = [];
  $('fNueva').reset(); acInt.limpiar(); $('iFotosActuales').innerHTML = '';
  $('activoInfo').textContent = ''; $('altaEquipo').classList.add('hidden');
  $('iTitulo').textContent = 'Nueva intervención'; $('guardar').textContent = 'Guardar intervención';
  $('iCancelar').classList.add('hidden'); $('fecha').value = today();
}
function editarIntervencion(it, origen) {
  go('interv');
  salirEdicion();
  editandoInt = it; origenEdicion = origen; fotosInt = [...(it.fotos || [])];
  $('iTitulo').textContent = `Editar intervención OT ${it.ot}`; $('guardar').textContent = 'Guardar cambios';
  $('iCancelar').classList.remove('hidden');
  $('fecha').value = it.fecha; $('ot').value = it.ot; $('activo').value = it.n_activo; $('ubicacion').value = it.ubicacion;
  $('tipo').value = it.tipo_equipo; $('averia').value = it.descripcion_averia; $('reparacion').value = it.reparacion || '';
  $('estado').value = it.estado; $('obs').value = it.observaciones || '';
  actualizarActivo(true); pintarFotosInt(); window.scrollTo(0, 0);
}
$('iCancelar').addEventListener('click', () => { salirEdicion(); go(origenEdicion); });

$('fNueva').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('msg'), btn = $('guardar');
  msg.className = 'msg'; msg.textContent = 'Guardando…'; btn.disabled = true;
  try {
    msg.textContent = acInt.lista.length ? `Subiendo ${acInt.lista.length} foto(s)…` : 'Guardando…';
    const nuevas = await conTimeout(subirFotos(acInt.lista.map(f => f.blob), '', true), 90000);
    msg.textContent = 'Guardando…';
    const fila = {
      fecha: $('fecha').value, ot: +$('ot').value, ubicacion: $('ubicacion').value.trim(),
      tipo_equipo: $('tipo').value, n_activo: $('activo').value.trim(),
      descripcion_averia: $('averia').value.trim(), reparacion: $('reparacion').value.trim() || null,
      estado: $('estado').value, observaciones: $('obs').value.trim() || null,
      fotos: [...fotosInt, ...nuevas]
    };
    if (editandoInt) {
      const { data, error } = await conTimeout(sb.from('intervenciones').update(fila).eq('id', editandoInt.id).select().single());
      if (error) throw error;
      if (fotosIntQuitadas.length) await sb.storage.from(BUCKET).remove(fotosIntQuitadas);
      for (const arr of [items, resultados]) { const k = arr.findIndex(y => y.id === data.id); if (k >= 0) arr[k] = data; }
      const origen = origenEdicion;
      salirEdicion(); go(origen);
      if (origen === 'buscar') render(resultados, $('resultados'));
      return;
    }
    const { error } = await conTimeout(sb.from('intervenciones').insert(fila));
    if (error) throw error;
    salirEdicion();
    msg.className = 'msg okk'; msg.textContent = 'Intervención guardada ✔';
  } catch (err) {
    msg.className = 'msg err'; msg.textContent = 'Error: ' + (err.message || err);
  } finally { btn.disabled = false; }
});

/* ---------- Tarjetas de intervención (Historial y Buscar) ---------- */
function diasAbierta(fecha) {
  const d = Math.floor((new Date(today()) - new Date(fecha)) / 86400000);
  return d <= 0 ? 'abierta hoy' : d === 1 ? 'abierta hace 1 día' : `abierta hace ${d} días`;
}

async function render(vis, cont) {
  if (!vis.length) { cont.innerHTML = '<p>No hay intervenciones.</p>'; return; }
  cont.innerHTML = vis.map(i => `
    <div class="card item" data-id="${i.id}">
      <h3>OT ${esc(i.ot)} · ${esc(i.tipo_equipo)} <span class="badge ${esc(i.estado)}">${esc(i.estado)}</span></h3>
      <div class="meta">${esc(i.fecha)} · ${esc(i.ubicacion)} · Activo ${esc(i.n_activo)}${i.estado === 'Bloqueado' ? ' · ' + diasAbierta(i.fecha) : ''}</div>
      <p><b>Avería:</b> ${esc(i.descripcion_averia)}</p>
      ${i.reparacion ? `<p><b>Reparación:</b> ${esc(i.reparacion)}</p>` : ''}
      ${i.observaciones ? `<p><b>Obs.:</b> ${esc(i.observaciones)}</p>` : ''}
      ${thumbs(i.fotos)}
      <div class="actions"><button data-act="editar">Editar</button>${i.estado === 'Bloqueado' ? '<button data-act="reparar">Marcar como reparado</button>' : ''}<button class="del" data-act="del-int">Eliminar</button></div>
    </div>`).join('');
  await cargarMiniaturas(cont);
}

const buscarInt = id => items.find(x => x.id === id) || resultados.find(x => x.id === id) || pendientes.find(x => x.id === id);

async function accionIntervencion(e) {
  const act = e.target.dataset.act;
  if (!['del-int', 'reparar', 'editar'].includes(act)) return;
  const card = e.target.closest('.item'), id = card.dataset.id, it = buscarInt(id);
  if (act === 'editar') return editarIntervencion(it, card.closest('#pLista') ? 'inicio' : card.closest('#resultados') ? 'buscar' : 'lista');
  if (act === 'del-int') {
    if (!confirm('¿Eliminar esta intervención?')) return;
    if (it?.fotos?.length) await sb.storage.from(BUCKET).remove(it.fotos);
    const { error } = await sb.from('intervenciones').delete().eq('id', id);
    if (error) return alert(error.message);
    items = items.filter(x => x.id !== id); resultados = resultados.filter(x => x.id !== id); pendientes = pendientes.filter(x => x.id !== id);
    card.remove(); pintarPendientesTitulo();
  } else {
    const rep = prompt('Reparación realizada (puedes dejarlo como está):', it?.reparacion || '');
    if (rep === null) return;
    const { error } = await sb.from('intervenciones').update({ estado: 'Reparado', reparacion: rep.trim() || null }).eq('id', id);
    if (error) return alert(error.message);
    for (const arr of [items, resultados]) { const x = arr.find(y => y.id === id); if (x) { x.estado = 'Reparado'; x.reparacion = rep.trim() || null; } }
    pendientes = pendientes.filter(x => x.id !== id);
    if (!$('vLista').classList.contains('hidden')) pintarHistorial();
    else if (!$('vBuscar').classList.contains('hidden')) render(resultados, $('resultados'));
    else { card.remove(); pintarPendientesTitulo(); }
  }
}
$('lista').addEventListener('click', accionIntervencion);
$('resultados').addEventListener('click', accionIntervencion);
$('pLista').addEventListener('click', accionIntervencion);

/* ---------- Pendientes (en Inicio): intervenciones no terminadas (estado Bloqueado) ---------- */
function pintarPendientesTitulo() {
  $('pTitulo').innerHTML = `Pendientes <span class="cuenta${pendientes.length ? '' : ' cero'}">${pendientes.length}</span>`;
  if (!pendientes.length) $('pLista').innerHTML = '<p class="meta">No hay intervenciones pendientes 🎉</p>';
}
async function cargarPendientes() {
  const { data, error } = await sb.from('intervenciones').select('*').neq('estado', 'Reparado')
    .order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(200);
  if (error) { $('pLista').innerHTML = `<p class="err">${esc(error.message)}</p>`; return; }
  pendientes = data; pintarPendientesTitulo();
  if (data.length) await render(data, $('pLista'));
}

/* ---------- Historial ---------- */
async function cargarHistorial() {
  $('lista').innerHTML = '<p>Cargando…</p>';
  const { data, error } = await sb.from('intervenciones').select('*').order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(500);
  if (error) { $('lista').innerHTML = `<p class="err">${esc(error.message)}</p>`; return; }
  items = data; pintarHistorial();
}
function pintarHistorial() {
  render(items.filter(coincideHistorial), $('lista'));
}
function coincideHistorial(i) {
  const q = norm($('filtro').value), t = $('hTipo').value;
  return (!t || i.tipo_equipo === t) && (!q || norm([i.ot, i.ubicacion, i.n_activo, i.tipo_equipo, i.descripcion_averia].join(' ')).includes(q));
}
$('filtro').addEventListener('input', pintarHistorial);
$('hTipo').addEventListener('change', pintarHistorial);

/* ---------- Buscar (activo y/o tipo; más reciente primero) ---------- */
function historialUbicaciones(lista) {
  if (!lista.length) return '';
  const filas = lista.map((u, i) => {
    const anterior = lista[i + 1];
    const texto = anterior ? `${esc(anterior.ubicacion || '—')} → <b>${esc(u.ubicacion || '—')}</b>` : `Alta en <b>${esc(u.ubicacion || '—')}</b>`;
    return `<li><span class="meta">${esc(u.fecha)}</span> ${texto}</li>`;
  }).join('');
  const cambios = lista.length - 1;
  return `<div class="ubic"><b>Historial de ubicaciones</b> <span class="meta">(${cambios ? cambios + ' cambio(s)' : 'sin cambios'})</span><ul>${filas}</ul></div>`;
}

async function buscar() {
  const activo = $('bActivo').value.trim(), tipo = $('bTipo').value, msg = $('bMsg');
  $('bEquipo').innerHTML = ''; $('resultados').innerHTML = ''; $('bExport').classList.add('hidden'); $('bExpMsg').textContent = '';
  if (!activo && !tipo) { msg.className = 'msg err'; msg.textContent = 'Indica un nº de activo o un tipo de equipo.'; return; }
  msg.className = 'msg'; msg.textContent = 'Buscando…';
  let q = sb.from('intervenciones').select('*');
  if (activo) q = q.ilike('n_activo', activo.replace(/[\\%_]/g, '\\$&'));
  if (tipo) q = q.eq('tipo_equipo', tipo);
  const { data, error } = await q.order('fecha', { ascending: false }).order('created_at', { ascending: false }).limit(500);
  if (error) { msg.className = 'msg err'; msg.textContent = error.message; return; }
  resultados = data;
  msg.textContent = `${data.length} intervención(es), de más reciente a más antigua.`;
  const eq = activo && buscarEquipo(activo);
  let ubic = [];
  if (eq) {
    // Cambios de ubicación del equipo (los registra la base de datos al dar de alta o cambiar la ubicación)
    const r = await sb.from('equipo_ubicaciones').select('ubicacion,fecha,created_at').eq('equipo_id', eq.id).order('fecha', { ascending: false }).order('created_at', { ascending: false });
    ubic = r.data || [];
  }
  if (eq) $('bEquipo').innerHTML = `<div class="eqcard"><b>${esc(eq.tipo_equipo)} · ${esc(eq.n_activo)}</b><br>${esc([eq.marca, eq.modelo].filter(Boolean).join(' '))}${eq.n_serie ? ' · S/N ' + esc(eq.n_serie) : ''}${eq.anio ? ' · ' + esc(eq.anio) : ''}${eq.harting ? ' · Harting: ' + esc(eq.harting) : ''}<br>Ubicación: ${esc(eq.ubicacion_actual || '—')} (${esc(eq.ubicacion_fecha)})${historialUbicaciones(ubic)}</div>`;
  $('bExport').classList.toggle('hidden', !data.length);
  render(data, $('resultados'));
}
$('fBuscar').addEventListener('submit', e => { e.preventDefault(); buscar(); });

/* ---------- Equipos ---------- */
let editando = null, fotosEquipo = [], fotosQuitadas = [], fechaTocada = false, nuevasFotos = [];
const MAX_FOTOS = 12;

async function cargarEquipos(silencioso) {
  if (!silencioso) $('equiposLista').innerHTML = '<p>Cargando…</p>';
  const { data, error } = await sb.from('equipos').select('*').order('n_activo');
  if (error) { if (!silencioso) $('equiposLista').innerHTML = `<p class="err">${esc(error.message)}</p>`; return; }
  equipos = data;
  $('listaActivos').innerHTML = equipos.map(e => `<option value="${esc(e.n_activo)}">${esc(e.tipo_equipo)}</option>`).join('');
  if (!silencioso) pintarEquipos();
}

async function pintarEquipos() {
  const q = norm($('eFiltro').value), t = $('eFiltroTipo').value;
  const vis = equipos.filter(e => (!t || e.tipo_equipo === t) && (!q || norm([e.n_activo, e.marca, e.modelo, e.n_serie, e.anio, e.ubicacion_actual, e.tipo_equipo].join(' ')).includes(q)));
  const c = $('equiposLista');
  if (!vis.length) { c.innerHTML = '<p>No hay equipos.</p>'; return; }
  c.innerHTML = vis.map(e => `
    <div class="card item" data-id="${e.id}">
      <h3>${esc(e.tipo_equipo)} · ${esc(e.n_activo)}</h3>
      <div class="meta">${esc([e.marca, e.modelo].filter(Boolean).join(' ') || 'Sin marca/modelo')}${e.n_serie ? ' · S/N ' + esc(e.n_serie) : ''}${e.anio ? ' · ' + esc(e.anio) : ''}${e.harting ? ' · Harting: ' + esc(e.harting) : ''}</div>
      <p><b>Ubicación:</b> ${esc(e.ubicacion_actual || '—')} <span class="meta">(desde ${esc(e.ubicacion_fecha)})</span></p>
      ${thumbs(e.fotos)}
      <div class="actions">
        <button data-act="editar">Editar</button>
        <button data-act="historial">Ver historial</button>
        <button data-act="compartir">Compartir</button>
        <button class="del" data-act="del-eq">Eliminar</button>
      </div>
    </div>`).join('');
  await cargarMiniaturas(c);
}
$('eFiltro').addEventListener('input', pintarEquipos);
$('eFiltroTipo').addEventListener('change', pintarEquipos);

$('equiposLista').addEventListener('click', async e => {
  const act = e.target.dataset.act; if (!act) return;
  const id = e.target.closest('.item').dataset.id, eq = equipos.find(x => x.id === id);
  if (act === 'editar') abrirFormEquipo(eq);
  if (act === 'compartir') compartirEquipo(eq, e.target);
  if (act === 'historial') { go('buscar'); $('bActivo').value = eq.n_activo; $('bTipo').value = ''; buscar(); }
  if (act === 'del-eq') {
    if (!confirm(`¿Eliminar el equipo ${eq.n_activo}? Sus intervenciones se conservan.`)) return;
    if (eq.fotos?.length) await sb.storage.from(BUCKET).remove(eq.fotos);
    const { error } = await sb.from('equipos').delete().eq('id', id);
    if (error) return alert(error.message);
    await cargarEquipos();
  }
});

function cerrarFormEquipo() { $('fEquipo').classList.add('hidden'); $('eLista').classList.remove('hidden'); editando = null; }
function abrirFormEquipo(eq, pre) {
  editando = eq || null; fotosEquipo = [...(eq?.fotos || [])]; fotosQuitadas = []; fechaTocada = false;
  nuevasFotos.forEach(f => URL.revokeObjectURL(f.url)); nuevasFotos = [];
  $('fEquipo').reset(); $('ePrev').innerHTML = ''; $('eMsg').textContent = ''; $('eFotosInfo').textContent = '';
  $('eTitulo').textContent = eq ? `Editar equipo ${eq.n_activo}` : 'Nuevo equipo';
  $('eTipo').value = eq?.tipo_equipo || ''; $('eActivo').value = eq?.n_activo || '';
  $('eMarca').value = eq?.marca || ''; $('eModelo').value = eq?.modelo || ''; $('eSerie').value = eq?.n_serie || '';
  $('eAnio').value = eq?.anio || ''; $('eHarting').value = eq?.harting || ''; $('eUbic').value = eq?.ubicacion_actual || '';
  $('eFecha').value = eq?.ubicacion_fecha || today();
  if (pre && !eq) { $('eActivo').value = pre.n_activo || ''; if (pre.tipo_equipo) $('eTipo').value = pre.tipo_equipo; $('eUbic').value = pre.ubicacion || ''; }
  pintarFotosActuales();
  $('eLista').classList.add('hidden'); $('fEquipo').classList.remove('hidden'); window.scrollTo(0, 0);
}
$('eNuevo').addEventListener('click', () => abrirFormEquipo(null));
$('eCancelar').addEventListener('click', () => { if (origenInterv) volverAIntervencion(); else cerrarFormEquipo(); });
const kb = n => Math.round(n / 1024) + ' KB';
function pintarNuevas() {
  const c = $('ePrev'); c.innerHTML = '';
  nuevasFotos.forEach((f, idx) => {
    const w = document.createElement('div'); w.className = 'ph';
    w.innerHTML = `<img src="${f.url}"><button type="button" title="Quitar">✕</button>`;
    w.querySelector('button').onclick = () => { URL.revokeObjectURL(f.url); nuevasFotos.splice(idx, 1); pintarNuevas(); };
    c.appendChild(w);
  });
  const total = nuevasFotos.reduce((s, f) => s + f.blob.size, 0);
  $('eFotosInfo').className = 'msg';
  $('eFotosInfo').textContent = nuevasFotos.length ? `${nuevasFotos.length} foto(s) nueva(s) · ${kb(total)} en total (reducidas)` : '';
}
// Las fotos se acumulan (se pueden añadir en varias tandas) y se reducen al elegirlas
for (const _id of ['eFotos', 'eCamFotos']) $(_id).addEventListener('change', async () => {
  const files = [...$(_id).files]; $(_id).value = '';
  const info = $('eFotosInfo');
  for (const file of files) {
    if (fotosEquipo.length + nuevasFotos.length >= MAX_FOTOS) { info.className = 'msg err'; info.textContent = `Máximo ${MAX_FOTOS} fotos por equipo.`; break; }
    info.className = 'msg'; info.textContent = 'Reduciendo fotos…';
    const blob = await comprimir(file);
    nuevasFotos.push({ blob, url: URL.createObjectURL(blob) });
    pintarNuevas();
  }
});
$('eFecha').addEventListener('change', () => { fechaTocada = true; });
// Al cambiar la ubicación de un equipo existente, la fecha de registro pasa a hoy (editable)
$('eUbic').addEventListener('input', () => { if (editando && !fechaTocada) $('eFecha').value = today(); });

async function pintarFotosActuales() {
  const c = $('eFotosActuales'); c.innerHTML = '';
  if (!fotosEquipo.length) return;
  const { data } = await sb.storage.from(BUCKET).createSignedUrls(fotosEquipo, 3600);
  (data || []).forEach(d => {
    if (!d.signedUrl) return;
    const w = document.createElement('div'); w.className = 'ph';
    w.innerHTML = `<img src="${d.signedUrl}"><button type="button" title="Quitar">✕</button>`;
    w.querySelector('button').onclick = () => { fotosEquipo = fotosEquipo.filter(p => p !== d.path); fotosQuitadas.push(d.path); pintarFotosActuales(); };
    c.appendChild(w);
  });
}

$('fEquipo').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('eMsg'), btn = $('eGuardar');
  if ($('eTipo').value === '__nuevo__' || !$('eTipo').value) { msg.className = 'msg err'; msg.textContent = 'Selecciona un tipo de equipo.'; return; }
  msg.className = 'msg'; msg.textContent = 'Guardando…'; btn.disabled = true;
  try {
    msg.textContent = nuevasFotos.length ? `Subiendo ${nuevasFotos.length} foto(s)…` : 'Guardando…';
    const nuevas = await conTimeout(subirFotos(nuevasFotos.map(f => f.blob), 'equipos/', true), 90000);
    const fila = {
      tipo_equipo: $('eTipo').value, n_activo: $('eActivo').value.trim(),
      marca: $('eMarca').value.trim() || null, modelo: $('eModelo').value.trim() || null,
      n_serie: $('eSerie').value.trim() || null, anio: $('eAnio').value.trim() || null, harting: $('eHarting').value || null,
      ubicacion_actual: $('eUbic').value.trim() || null, ubicacion_fecha: $('eFecha').value,
      fotos: [...fotosEquipo, ...nuevas]
    };
    msg.textContent = 'Guardando…';
    const r = await conTimeout(editando ? sb.from('equipos').update(fila).eq('id', editando.id) : sb.from('equipos').insert(fila));
    if (r.error) throw r.error;
    if (fotosQuitadas.length) await sb.storage.from(BUCKET).remove(fotosQuitadas);
    nuevasFotos.forEach(f => URL.revokeObjectURL(f.url)); nuevasFotos = [];
    await conTimeout(cargarEquipos());
    cerrarFormEquipo();
    if (origenInterv) volverAIntervencion(); else pintarEquipos();
  } catch (err) {
    msg.className = 'msg err';
    msg.textContent = err.code === '23505' ? 'Ya existe un equipo con ese Nº de activo.' : 'Error: ' + (err.message || err);
  } finally { btn.disabled = false; }
});

/* ---------- Exportar a Excel (sin fotografías) ---------- */
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
function cargarXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = XLSX_URL;
    s.onload = () => res(window.XLSX);
    s.onerror = () => rej(new Error('No se pudo cargar el generador de Excel. Comprueba la conexión.'));
    document.head.appendChild(s);
  });
}
async function traerTodo(tabla, cols, orden) {
  const out = [];
  for (let d = 0; ; d += 1000) {
    let q = sb.from(tabla).select(cols);
    for (const [c, asc] of orden) q = q.order(c, { ascending: asc });
    const { data, error } = await conTimeout(q.range(d, d + 999));
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
function descargarXlsx(hoja, filas, archivo) {
  const ws = XLSX.utils.json_to_sheet(filas);
  const cols = Object.keys(filas[0]);
  ws['!cols'] = cols.map(c => ({ wch: Math.min(60, Math.max(c.length, ...filas.map(f => String(f[c] ?? '').length)) + 2) }));
  ws['!autofilter'] = { ref: ws['!ref'] };
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, hoja);
  XLSX.writeFile(wb, archivo);
}
async function exportar(btn, msgEl, tarea) {
  btn.disabled = true; msgEl.className = 'msg'; msgEl.textContent = 'Preparando Excel…';
  try {
    await cargarXLSX();
    const n = await tarea();
    msgEl.className = n ? 'msg okk' : 'msg err';
    msgEl.textContent = n ? `Excel descargado ✔ (${n} filas)` : 'No hay datos que exportar.';
  } catch (err) { msgEl.className = 'msg err'; msgEl.textContent = 'Error: ' + (err.message || err); }
  finally { btn.disabled = false; }
}
const filaHistorial = i => ({
  'Fecha': i.fecha, 'OT': i.ot, 'Nº Activo': i.n_activo, 'Tipo de equipo': i.tipo_equipo, 'Ubicación': i.ubicacion,
  'Descripción avería': i.descripcion_averia, 'Reparación': i.reparacion || '', 'Estado': i.estado, 'Observaciones': i.observaciones || ''
});

// Listado de equipos (columnas A–J), indicando si tienen una avería activa (intervención no reparada)
$('eExport').addEventListener('click', () => exportar($('eExport'), $('eExpMsg'), async () => {
  const eqs = await traerTodo('equipos', '*', [['tipo_equipo', true], ['n_activo', true]]);
  const ints = await traerTodo('intervenciones', 'n_activo,estado', [['fecha', false]]);
  const filas = eqs.map(e => {
    const activa = ints.some(i => norm(i.n_activo) === norm(e.n_activo) && i.estado !== 'Reparado');
    return {
      'Tipo de equipo': e.tipo_equipo, 'Nº Activo': e.n_activo, 'Marca': e.marca || '', 'Modelo': e.modelo || '',
      'Nº Serie': e.n_serie || '', 'Año': e.anio || '', 'Harting': e.harting || '',
      'Ubicación actual': e.ubicacion_actual || '', 'Fecha ubicación': e.ubicacion_fecha || '',
      'Avería activa': activa ? 'Sí' : 'No'
    };
  });
  if (filas.length) descargarXlsx('Equipos', filas, `equipos_${today()}.xlsx`);
  return filas.length;
}));

// Historial de intervenciones (respeta el tipo y el texto de búsqueda que haya en pantalla)
$('hExport').addEventListener('click', () => exportar($('hExport'), $('hExpMsg'), async () => {
  const todas = await traerTodo('intervenciones', '*', [['fecha', false], ['created_at', false]]);
  const filas = todas.filter(coincideHistorial).map(filaHistorial);
  if (filas.length) descargarXlsx('Historial', filas, `historial_${today()}.xlsx`);
  return filas.length;
}));

// Resultados de la búsqueda actual (p. ej. el historial de un equipo)
$('bExportBtn').addEventListener('click', () => exportar($('bExportBtn'), $('bExpMsg'), async () => {
  const filas = resultados.map(filaHistorial);
  const ref = ($('bActivo').value.trim() || $('bTipo').value || 'busqueda').replace(/[^\w-]+/g, '_');
  if (filas.length) descargarXlsx('Historial', filas, `historial_${ref}_${today()}.xlsx`);
  return filas.length;
}));

/* ---------- Compartir ficha de equipo (imagen con datos y fotos) ---------- */
function aviso(texto, ms = 4000) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = texto; t.classList.add('on'); clearTimeout(aviso.h); aviso.h = setTimeout(() => t.classList.remove('on'), ms);
}
function partirTexto(ctx, texto, maxW) {
  const out = [];
  for (const parr of String(texto).split('\n')) {
    let l = '';
    for (const p of parr.split(' ')) { const t = l ? l + ' ' + p : p; if (ctx.measureText(t).width > maxW && l) { out.push(l); l = p; } else l = t; }
    out.push(l);
  }
  return out;
}
async function datosFicha(eq) {
  const { data } = await conTimeout(sb.from('intervenciones').select('ot,fecha,descripcion_averia').neq('estado', 'Reparado').ilike('n_activo', eq.n_activo.replace(/[\\%_]/g, '\\$&')).order('fecha', { ascending: false }));
  const abiertas = data || [];
  const filas = [
    ['Marca', eq.marca], ['Modelo', eq.modelo], ['Nº Serie', eq.n_serie], ['Año', eq.anio], ['Harting', eq.harting],
    ['Ubicación', eq.ubicacion_actual ? `${eq.ubicacion_actual} (desde ${eq.ubicacion_fecha})` : ''],
    ['Avería activa', abiertas.length ? abiertas.map(i => `OT ${i.ot} (${i.fecha}): ${i.descripcion_averia}`).join('\n') : 'No']
  ].filter(([, v]) => v);
  return { filas, activa: abiertas.length > 0 };
}
async function crearFicha(eq) {
  const { filas, activa } = await datosFicha(eq);
  const imgs = [];
  for (const p of eq.fotos || []) {
    try { const { data, error } = await conTimeout(sb.storage.from(BUCKET).download(p), 30000); if (!error && data) imgs.push(await createImageBitmap(data)); } catch { /* foto no disponible */ }
  }
  const W = 1080, P = 40, GAP = 12, ETQ = 250, FONT = '"Segoe UI", system-ui, sans-serif';
  const medir = document.createElement('canvas').getContext('2d'); medir.font = `30px ${FONT}`;
  const bloques = filas.map(([k, v]) => ({ k, lineas: partirTexto(medir, v, W - 2 * P - ETQ) }));
  const altoDatos = bloques.reduce((s, b) => s + b.lineas.length * 40 + 12, 0);
  const cols = imgs.length <= 1 ? 1 : imgs.length <= 4 ? 2 : 3;
  const cw = Math.floor((W - 2 * P - GAP * (cols - 1)) / cols), ch = Math.round(cw * 0.75);
  const filasImg = Math.ceil(imgs.length / cols);
  const altoFotos = imgs.length ? filasImg * (ch + GAP) + 20 : 0;
  const H = 130 + 30 + altoDatos + altoFotos + 70;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#1e40af'; x.fillRect(0, 0, W, 130);
  x.fillStyle = '#fff'; x.textBaseline = 'alphabetic';
  x.font = `bold 50px ${FONT}`; x.fillText(`${eq.tipo_equipo} · ${eq.n_activo}`, P, 70, W - 2 * P);
  x.font = `26px ${FONT}`; x.fillText('Ficha de equipo', P, 108);
  let y = 130 + 30;
  for (const b of bloques) {
    x.font = `bold 28px ${FONT}`; x.fillStyle = '#6b7280'; x.fillText(b.k, P, y + 30);
    x.font = `30px ${FONT}`; x.fillStyle = b.k === 'Avería activa' && activa ? '#b91c1c' : '#111827';
    b.lineas.forEach((l, i) => x.fillText(l, P + ETQ, y + 30 + i * 40));
    y += b.lineas.length * 40 + 12;
  }
  y += 20;
  imgs.forEach((im, i) => {
    const cx = P + (i % cols) * (cw + GAP), cy = y + Math.floor(i / cols) * (ch + GAP);
    x.fillStyle = '#f3f4f6'; x.fillRect(cx, cy, cw, ch);
    const k = Math.min(cw / im.width, ch / im.height), w = im.width * k, h = im.height * k;
    x.drawImage(im, cx + (cw - w) / 2, cy + (ch - h) / 2, w, h);
  });
  x.font = `22px ${FONT}`; x.fillStyle = '#9ca3af'; x.fillText(`Diario de Intervenciones · ${today()}`, P, H - 28);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  const texto = [`${eq.tipo_equipo} · ${eq.n_activo}`, ...filas.map(([k, v]) => `${k}: ${v.replace(/\n/g, ' | ')}`)].join('\n');
  return { blob, texto, nombre: `ficha_${eq.n_activo.replace(/[^\w-]+/g, '_')}.jpg` };
}
const fichasListas = new Map();   // se reutiliza para poder compartir al instante en el siguiente toque
async function compartirEquipo(eq, btn) {
  const clave = JSON.stringify(eq);
  const txtOriginal = btn.textContent; btn.disabled = true;
  try {
    let f = fichasListas.get(eq.id);
    if (!f || f.clave !== clave) {
      btn.textContent = 'Preparando…';
      f = { ...(await crearFicha(eq)), clave }; fichasListas.set(eq.id, f);
    }
    const file = new File([f.blob], f.nombre, { type: 'image/jpeg' });
    const datos = { files: [file], title: `Equipo ${eq.n_activo}`, text: f.texto };
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share(datos); }
      catch (err) {
        if (err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') { aviso('Ficha lista: pulsa «Compartir» otra vez.'); return; }
        throw err;
      }
    } else {
      // Sin menú de compartir (p. ej. PC): se descarga la imagen y se copia el texto
      const a = document.createElement('a'); a.href = URL.createObjectURL(f.blob); a.download = f.nombre; document.body.appendChild(a); a.click(); a.remove();
      try { await navigator.clipboard.writeText(f.texto); } catch { /* sin portapapeles */ }
      aviso('Ficha descargada y datos copiados. Adjúntala en WhatsApp, Outlook…', 6000);
    }
  } catch (err) { aviso('No se pudo preparar la ficha: ' + (err.message || err), 6000); }
  finally { btn.disabled = false; btn.textContent = txtOriginal; }
}

// Botones «Hacer foto» (cámara) y «Añadir foto/archivo» (galería o archivos)
document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => $(b.dataset.open).click()));

iniciar();
