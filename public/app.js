const raiz = document.getElementById('raiz');
const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const fecha = ms => ms ? new Date(ms).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—';
let yo = null, vista = 'cobrar', sondeo = null, claveOp = null;

// Constructor de DOM seguro: todo texto entra con textContent (nunca innerHTML)
function h(tag, attrs, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of hijos.flat()) if (c != null) e.append(c);
  return e;
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''));

async function api(url, opc = {}) {
  const r = await fetch(url, { ...opc, headers: { 'Content-Type': 'application/json' }, body: opc.body && JSON.stringify(opc.body) });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && yo) { yo = null; pintar(); }
  if (!r.ok) throw Object.assign(new Error(d.error || 'Error'), { respondio: true });
  return d;
}

function pintar() {
  clearInterval(sondeo);
  raiz.replaceChildren(yo ? pantallaApp() : pantallaLogin());
}

// ---------- Login ----------
function pantallaLogin() {
  const msg = h('p', { class: 'msg err', role: 'alert' });
  const u = h('input', { id: 'u', autocomplete: 'username', required: true });
  const p = h('input', { id: 'p', type: 'password', autocomplete: 'current-password', required: true });
  const f = h('form', { onsubmit: async ev => {
    ev.preventDefault(); msg.textContent = '';
    try { yo = await api('/api/login', { method: 'POST', body: { usuario: u.value, password: p.value } }); vista = 'cobrar'; pintar(); }
    catch (e) { msg.textContent = e.respondio ? e.message : 'Sin conexión con el servidor'; }
  } }, h('label', { for: 'u' }, 'Usuario'), u, h('label', { for: 'p' }, 'Contraseña'), p, h('button', {}, 'Entrar'), msg);
  return h('section', {}, h('h1', {}, 'Zenbill'), h('p', { class: 'eslogan' }, 'Cobra fácil y vive tranquilo'),
    h('p', { class: 'aviso' }, 'Acceso para personal del negocio. Si eres cliente y vas a pagar, no necesitas entrar aquí: escanea el QR o autoriza la notificación en la app de tu banco.'), f,
    h('footer', { class: 'pie' }, h('a', { href: '/privacidad.html' }, 'Aviso de privacidad')));
}

// ---------- Estructura con pestañas ----------
function pantallaApp() {
  const tabs = [['cobrar', 'Cobrar'], ['historial', 'Historial'], ['ayuda', 'Ayuda']];
  if (yo.rol === 'admin') tabs.push(['admin', 'Admin']);
  const cuerpo = h('div');
  const nav = h('nav', { 'aria-label': 'Secciones' }, tabs.map(([k, t]) =>
    h('button', { 'aria-current': k === vista ? 'page' : null, onclick: () => { vista = k; pintar(); } }, t)));
  ({ cobrar: vCobrar, historial: vHistorial, ayuda: vAyuda, admin: vAdmin }[vista])(cuerpo);
  return h('div', {},
    h('header', { class: 'barra' }, h('div', {}, h('strong', {}, yo.negocio), h('small', {}, `${yo.usuario} · ${yo.rol}`)),
      h('button', { class: 'sec chico', onclick: async () => { await api('/api/logout', { method: 'POST', body: {} }); yo = null; pintar(); } }, 'Salir')),
    nav, cuerpo);
}

// ---------- Cobrar ----------
function vCobrar(el) {
  const monto = h('input', { id: 'm', type: 'text', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off' });
  const concepto = h('input', { id: 'c', maxlength: 40, placeholder: 'Ej. Pedido #1' });
  const tel = h('input', { id: 't', type: 'tel', inputmode: 'numeric', maxlength: 10, placeholder: '10 dígitos', autocomplete: 'off' });
  const msg = h('p', { class: 'msg', role: 'status' });
  const panel = h('div');
  const botones = [['qr', 'Cobrar con QR'], ['push', 'Enviar notificación al celular']].map(([tipo, t]) =>
    h('button', { type: 'button', class: tipo === 'push' ? 'sec' : '', onclick: () => crear(tipo) }, t));
  [monto, concepto, tel].forEach(i => i.addEventListener('input', () => { claveOp = null; }));

  async function crear(tipo) {
    clearInterval(sondeo); panel.replaceChildren(); msg.className = 'msg espera'; msg.textContent = 'Creando cobro…';
    botones.forEach(b => b.disabled = true);
    claveOp ||= uuid(); // si falla la red, el reintento usa la misma clave y no duplica el cobro
    try {
      const c = await api('/api/cobros', { method: 'POST', body: { tipo, monto: monto.value.replace(',', '.'), concepto: concepto.value, telefono: tel.value, clave: claveOp } });
      claveOp = null; msg.textContent = '';
      seguir(c, tipo);
    } catch (e) {
      if (e.respondio) claveOp = null;
      msg.className = 'msg err'; msg.textContent = '❌ ' + (e.respondio ? e.message : 'Sin conexión. Revisa el Historial antes de reintentar.');
    }
    botones.forEach(b => b.disabled = false);
  }

  function seguir(c, tipo) {
    const dibujar = c => {
      const partes = [h('p', { class: 'monto' }, MXN.format(c.monto)), h('p', {}, `${c.concepto} · folio ${c.folio}`)];
      if (c.estado === 'PENDIENTE') {
        if (c.qrImagen) partes.push(h('img', { class: 'qr', src: c.qrImagen, alt: 'Código QR de cobro CoDi' }), h('p', { class: 'aviso' }, 'Pide al cliente abrir la app de su banco y escanear el QR (opción CoDi).'));
        else partes.push(h('p', {}, `Notificación enviada al celular terminación ${c.telefonoUlt4}. El cliente debe autorizarla en su app bancaria.`));
        partes.push(h('p', { class: 'estado wait' }, '⏳ Esperando pago…'), h('p', { class: 'aviso' }, `Vence a las ${fecha(c.expira)}. No se puede cancelar: si te equivocaste, espera a que venza.`));
      } else if (c.estado === 'PAGADO') partes.push(h('p', { class: 'estado ok' }, '✅ ¡Pago recibido!'));
      else if (c.estado === 'REVISION') partes.push(h('p', { class: 'estado wait' }, '⚠ Llegó un pago con monto distinto. Avisa al administrador.'));
      else if (c.estado === 'EXPIRADO') partes.push(h('p', { class: 'estado bad' }, 'El cobro expiró. No se hizo ningún cargo.'));
      else partes.push(h('p', { class: 'estado bad' }, 'El cobro no se pudo crear.'));
      if (c.estado !== 'PENDIENTE') {
        const url = location.origin + '/r/' + c.token;
        const campo = h('input', { class: 'enlace', readonly: true, value: url, 'aria-label': 'Enlace del recibo' });
        const copiar = h('button', { type: 'button', class: 'sec', onclick: async () => {
          try { await navigator.clipboard.writeText(url); copiar.textContent = 'Enlace copiado ✓'; }
          catch { campo.select(); copiar.textContent = 'Selecciónalo y cópialo'; }
        } }, 'Copiar enlace del recibo');
        partes.push(h('p', {}, h('a', { href: '/r/' + c.token, target: '_blank', rel: 'noopener' }, 'Ver recibo')), campo, copiar);
      }
      panel.replaceChildren(h('div', { class: 'caja' }, partes));
    };
    dibujar(c);
    if (c.estado !== 'PENDIENTE') return;
    sondeo = setInterval(async () => {
      try { const n = await api('/api/cobros/' + c.id); dibujar(n); if (n.estado !== 'PENDIENTE') clearInterval(sondeo); } catch { /* reintenta */ }
    }, 2500);
  }

  el.append(h('h1', {}, 'Cobrar'),
    h('details', {}, h('summary', {}, '¿Primera vez? Cómo funciona'), h('ol', {},
      h('li', {}, 'Escribe el monto y un concepto.'), h('li', {}, 'Elige QR (el cliente escanea con su app de banco) o notificación (escribe su celular).'),
      h('li', {}, 'Espera el ✅. El dinero llega directo a la cuenta del negocio; esta app nunca lo toca.'), h('li', {}, 'Comparte el recibo si el cliente lo pide.'))),
    h('label', { for: 'm' }, 'Monto (MXN)'), monto, h('label', { for: 'c' }, 'Concepto'), concepto,
    h('label', { for: 't' }, 'Celular del cliente (solo para notificación)'), tel, ...botones, msg, panel);
}

// ---------- Historial ----------
function tablaCobros(lista, conCajero) {
  return h('div', { class: 'tabla' }, h('table', {}, h('thead', {}, h('tr', {}, ['Folio', 'Fecha', 'Concepto', 'Monto', 'Estado', conCajero ? 'Cajero' : null, ''].map(t => t != null ? h('th', {}, t) : null))),
    h('tbody', {}, lista.map(c => h('tr', {}, h('td', {}, c.folio), h('td', {}, fecha(c.creado)), h('td', {}, c.concepto), h('td', {}, MXN.format(c.monto)),
      h('td', {}, h('span', { class: 'chip ' + c.estado }, c.estado), c.requiereRevision ? ' ⚠' : ''), conCajero ? h('td', {}, c.cajero) : null,
      h('td', {}, h('a', { href: '/r/' + c.token, target: '_blank', rel: 'noopener' }, 'Recibo')))))));
}
async function vHistorial(el) {
  el.append(h('h1', {}, 'Historial'));
  const sitio = h('div', {}, 'Cargando…'); el.append(sitio);
  try {
    const lista = await api('/api/cobros' + (yo.rol === 'admin' ? '?todos=1' : ''));
    sitio.replaceChildren(lista.length ? tablaCobros(lista, yo.rol === 'admin') : h('p', {}, 'Aún no hay cobros.'));
  } catch (e) { sitio.textContent = e.message; }
}

// ---------- Ayuda ----------
function vAyuda(el) {
  el.append(h('h1', {}, 'Guía rápida'),
    h('h2', {}, 'Cómo cobrar'), h('ol', {}, h('li', {}, 'En "Cobrar" escribe monto y concepto.'), h('li', {}, 'QR: muestra la pantalla al cliente; él escanea con la app de su banco.'),
      h('li', {}, 'Notificación: escribe su celular (10 dígitos); le llega una solicitud de pago CoDi.'), h('li', {}, 'Espera el ✅ "Pago recibido" antes de entregar el producto o servicio.')),
    h('h2', {}, 'Qué significa cada estado'), h('ul', {}, h('li', {}, 'PENDIENTE: esperando que el cliente pague.'), h('li', {}, 'PAGADO: el dinero ya llegó a la cuenta del negocio.'),
      h('li', {}, 'EXPIRADO: nadie pagó a tiempo; no hubo ningún cargo.'), h('li', {}, 'ERROR: no se pudo crear el cobro; no hubo ningún cargo.'), h('li', {}, 'REVISION / ⚠: algo no cuadra (monto distinto o pago doble). Avisa al administrador.')),
    h('h2', {}, 'Si algo sale mal'), h('ul', {}, h('li', {}, 'El cliente dice que pagó pero no ves ✅: espera 30 s y revisa el Historial. Si sigue igual, pídele su comprobante bancario y avisa al administrador.'),
      h('li', {}, 'Un cobro no se puede cancelar: vence solo.'), h('li', {}, 'Las devoluciones las hace el administrador desde la cuenta bancaria del negocio.')),
    h('p', { class: 'aviso' }, 'El cliente no necesita cuenta en esta app: paga desde su propio banco con CoDi.'));
}

// ---------- Administración ----------
async function vAdmin(el) {
  el.append(h('h1', {}, 'Administración'));
  const rev = h('div'), usr = h('div'), aud = h('div');
  const nuevoU = h('input', { id: 'nu', autocomplete: 'off', placeholder: 'usuario' }), nuevoP = h('input', { id: 'np', type: 'password', autocomplete: 'new-password', placeholder: 'contraseña (10+ caracteres)' });
  const nuevoR = h('select', { 'aria-label': 'Rol' }, h('option', { value: 'cajero' }, 'Cajero'), h('option', { value: 'admin' }, 'Administrador'));
  const msg = h('p', { class: 'msg', role: 'status' });
  const recargar = () => cargar();
  async function cargar() {
    try {
      const [r, u, a] = await Promise.all([api('/api/admin/revision'), api('/api/admin/usuarios'), api('/api/admin/auditoria')]);
      rev.replaceChildren(r.length ? r.map(c => {
        const nota = h('input', { placeholder: 'Nota: p. ej. clave de rastreo de la devolución', 'aria-label': 'Nota de resolución' });
        return h('div', { class: 'caja' }, h('strong', {}, `Folio ${c.folio} · ${MXN.format(c.monto)} · ${c.cajero}`), h('p', {}, c.notaRevision), nota,
          h('button', { class: 'chico', onclick: async () => { try { await api(`/api/admin/cobros/${c.id}/resolver`, { method: 'POST', body: { nota: nota.value } }); recargar(); } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; } } }, 'Marcar resuelto'));
      }) : h('p', {}, 'Nada pendiente. ✅'));
      usr.replaceChildren(h('div', { class: 'tabla' }, h('table', {}, h('tbody', {}, u.map(x => h('tr', {}, h('td', {}, x.username), h('td', {}, x.role), h('td', {}, x.active ? 'activo' : 'desactivado'),
        h('td', {}, x.username === yo.usuario ? '' : h('button', { class: 'sec chico', onclick: async () => { await api(`/api/admin/usuarios/${x.id}/activo`, { method: 'POST', body: { activo: !x.active } }); recargar(); } }, x.active ? 'Desactivar' : 'Activar'))))))));
      aud.replaceChildren(h('div', { class: 'tabla' }, h('table', {}, h('tbody', {}, a.map(x => h('tr', {}, h('td', {}, fecha(x.ts)), h('td', {}, x.action), h('td', {}, [x.username, x.detail].filter(Boolean).join(' · '))))))));
    } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; }
  }
  el.append(h('h2', {}, 'Requieren revisión'), rev, h('h2', {}, 'Usuarios'), usr,
    h('h2', {}, 'Nuevo usuario'), nuevoU, nuevoP, nuevoR,
    h('button', { onclick: async () => { try { await api('/api/admin/usuarios', { method: 'POST', body: { usuario: nuevoU.value, password: nuevoP.value, rol: nuevoR.value } }); nuevoU.value = nuevoP.value = ''; msg.className = 'msg okc'; msg.textContent = 'Usuario creado'; recargar(); } catch (e) { msg.className = 'msg err'; msg.textContent = e.message; } } }, 'Crear usuario'),
    msg, h('h2', {}, 'Exportar'), h('p', {}, h('a', { href: '/api/admin/exportar.csv' }, 'Descargar todos los cobros (CSV)')),
    h('h2', {}, 'Bitácora reciente'), aud);
  cargar();
}

// ---------- Arranque ----------
(async () => { try { yo = await api('/api/yo'); } catch { yo = null; } pintar(); })();
