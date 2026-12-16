const express = require('express');
const path = require('node:path');
const { cargarConfig } = require('./lib/config');
const { abrir, crearAuditoria } = require('./lib/db');
const { crearPey } = require('./lib/pey');
const { crearCobros, errHttp } = require('./lib/cobros');
const A = require('./lib/auth');
const W = require('./lib/webhook');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const csv = v => { const s = String(v ?? ''); return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"'; };

function crearApp(cfg = cargarConfig(), peyInyectado) {
  const db = abrir(cfg.dbPath);
  const auditar = crearAuditoria(db);
  const pey = peyInyectado || crearPey({ key: cfg.peyKey, base: cfg.peyBase });
  const cobros = crearCobros({ db, pey, cfg, auditar });
  const limitador = A.crearLimitador();
  const fechaFmt = ms => ms ? new Date(ms).toLocaleString('es-MX', { timeZone: cfg.zona, dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    });
    if (req.path.startsWith('/api') || req.path.startsWith('/r/')) res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    next();
  });

  // ---- Webhook de pey (cuerpo crudo para poder verificar la firma) ----
  app.post('/webhooks/pey', express.raw({ type: '*/*', limit: '16kb' }), async (req, res) => {
    if (!cfg.webhookSecret) return res.status(404).end();
    const raw = req.body.toString('utf8');
    let id;
    try { id = W.verificar(cfg.webhookSecret, req.headers, raw); }
    catch (e) { auditar(null, 'webhook_rechazado', e.message, req.ip); return res.status(400).json({ error: 'Firma inválida' }); }
    try { await cobros.alWebhook(id, JSON.parse(raw)); res.json({ ok: true }); }
    catch (e) { console.error('[webhook]', e.message); res.status(500).json({ error: 'Error interno' }); }
  });

  app.use(express.json({ limit: '4kb' }));

  // ---- Protección CSRF: solo JSON y mismo origen ----
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET') return next();
    if (!req.is('application/json')) return res.status(415).json({ error: 'Se requiere JSON' });
    const o = req.headers.origin;
    if (o) { try { if (new URL(o).host !== req.headers.host) throw 0; } catch { return res.status(403).json({ error: 'Origen no permitido' }); } }
    next();
  });

  const exigir = (...roles) => (req, res, next) => {
    const u = A.usuarioDeSesion(db, req);
    if (!u) return res.status(401).json({ error: 'Inicia sesión' });
    if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: 'No tienes permiso para esto' });
    req.user = u; next();
  };

  // ---- Sesión ----
  app.post('/api/login', (req, res) => {
    const usuario = String(req.body?.usuario || '').toLowerCase().trim().slice(0, 64);
    const password = String(req.body?.password || '').slice(0, 200);
    const clave = usuario + '|' + req.ip;
    if (limitador.bloqueado(clave)) return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
    const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(usuario);
    const ok = A.verificarPassword(password, u ? u.pass_hash : A.DUMMY) && !!u; // mismo tiempo exista o no el usuario
    if (!ok) { limitador.fallo(clave); auditar(u?.id, 'login_fallido', usuario, req.ip); return res.status(401).json({ error: 'Usuario o contraseña incorrectos' }); }
    limitador.ok(clave);
    const token = A.crearSesion(db, u.id);
    res.set('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${A.SESION_MS / 1000}${cfg.cookieSecure ? '; Secure' : ''}`);
    auditar(u.id, 'login', null, req.ip);
    res.json({ usuario: u.username, rol: u.role, negocio: cfg.negocio });
  });
  app.post('/api/logout', (req, res) => {
    A.cerrarSesion(db, req);
    res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.json({ ok: true });
  });
  app.get('/api/yo', exigir(), (req, res) => res.json({ usuario: req.user.username, rol: req.user.role, negocio: cfg.negocio, maxMonto: cfg.maxCents / 100 }));

  // ---- Cobros (cajero y admin) ----
  app.post('/api/cobros', exigir(), async (req, res) => {
    const c = await cobros.crear({ user: req.user, ...req.body, clave: req.body?.clave, ip: req.ip });
    res.status(201).json(await cobros.vistaConQr(c));
  });
  app.get('/api/cobros', exigir(), (req, res) => {
    const todos = req.user.role === 'admin' && req.query.todos === '1';
    const filas = db.prepare(`SELECT c.*, u.username AS cajero FROM charges c JOIN users u ON u.id = c.user_id
      ${todos ? '' : 'WHERE c.user_id = ?'} ORDER BY c.id DESC LIMIT 200`).all(...(todos ? [] : [req.user.id]));
    res.json(filas.map(f => ({ ...cobros.vista(f), cajero: f.cajero })));
  });
  app.get('/api/cobros/:id', exigir(), async (req, res) => {
    const c = cobros.porId(Number(req.params.id));
    if (!c || (c.user_id !== req.user.id && req.user.role !== 'admin')) return res.status(404).json({ error: 'No existe' });
    res.json(await cobros.vistaConQr(c));
  });

  // ---- Administración (solo admin) ----
  const admin = exigir('admin');
  app.get('/api/admin/usuarios', admin, (req, res) =>
    res.json(db.prepare('SELECT id, username, role, active, created_at FROM users ORDER BY id').all()));
  app.post('/api/admin/usuarios', admin, (req, res) => {
    const usuario = String(req.body?.usuario || '').toLowerCase().trim();
    const { password, rol } = req.body || {};
    if (!/^[a-z0-9._-]{3,32}$/.test(usuario)) throw errHttp(400, 'Usuario: 3-32 caracteres (letras, números, . _ -)');
    if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw errHttp(400, 'La contraseña debe tener al menos 10 caracteres');
    if (!['admin', 'cajero'].includes(rol)) throw errHttp(400, 'Rol inválido');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(usuario)) throw errHttp(409, 'Ese usuario ya existe');
    db.prepare('INSERT INTO users (username, pass_hash, role, created_at) VALUES (?,?,?,?)').run(usuario, A.hashPassword(password), rol, Date.now());
    auditar(req.user.id, 'usuario_creado', `${usuario} (${rol})`, req.ip);
    res.status(201).json({ ok: true });
  });
  app.post('/api/admin/usuarios/:id/activo', admin, (req, res) => {
    const id = Number(req.params.id), activo = req.body?.activo ? 1 : 0;
    if (id === req.user.id) throw errHttp(400, 'No puedes desactivarte a ti mismo');
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(activo, id);
    if (!activo) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    auditar(req.user.id, activo ? 'usuario_activado' : 'usuario_desactivado', `id ${id}`, req.ip);
    res.json({ ok: true });
  });
  app.get('/api/admin/revision', admin, (req, res) =>
    res.json(db.prepare('SELECT c.*, u.username AS cajero FROM charges c JOIN users u ON u.id = c.user_id WHERE c.needs_review = 1 ORDER BY c.id DESC').all()
      .map(f => ({ ...cobros.vista(f), cajero: f.cajero }))));
  app.post('/api/admin/cobros/:id/resolver', admin, (req, res) => {
    const id = Number(req.params.id), nota = String(req.body?.nota || '').trim().slice(0, 200);
    if (!nota) throw errHttp(400, 'Escribe una nota (p. ej. la clave de rastreo de la devolución)');
    const c = cobros.porId(id);
    if (!c || !c.needs_review) throw errHttp(404, 'No requiere revisión');
    db.prepare(`UPDATE charges SET needs_review = 0, status = CASE WHEN status='REVISION' THEN 'PAGADO' ELSE status END,
      review_note = COALESCE(review_note || ' | ', '') || ? WHERE id = ?`).run(`RESUELTO por ${req.user.username}: ${nota}`, id);
    auditar(req.user.id, 'revision_resuelta', `cobro ${id}: ${nota}`, req.ip);
    res.json({ ok: true });
  });
  app.get('/api/admin/auditoria', admin, (req, res) =>
    res.json(db.prepare('SELECT a.ts, a.action, a.detail, a.ip, u.username FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 150').all()));
  app.get('/api/admin/exportar.csv', admin, (req, res) => {
    const f = db.prepare('SELECT c.*, u.username AS cajero FROM charges c JOIN users u ON u.id = c.user_id ORDER BY c.id').all();
    const filas = [['folio', 'fecha', 'cajero', 'tipo', 'concepto', 'monto_mxn', 'estado', 'pagado_en', 'clave_rastreo', 'revision', 'nota']];
    for (const c of f) filas.push([String(c.id).padStart(6, '0'), new Date(c.created_at).toISOString(), c.cajero, c.tipo, c.concept,
      (c.amount_cents / 100).toFixed(2), c.status, c.paid_at ? new Date(c.paid_at).toISOString() : '', c.tracking_key, c.needs_review ? 'SI' : '', c.review_note]);
    auditar(req.user.id, 'exportacion_csv', null, req.ip);
    res.type('text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="cobros.csv"').send('\ufeff' + filas.map(r => r.map(csv).join(',')).join('\r\n'));
  });

  // ---- Recibo público (el pagador NO necesita cuenta: solo un enlace con token secreto) ----
  const TITULOS = {
    PAGADO: ['ok', 'Pago recibido', 'El negocio recibió tu pago.'],
    REVISION: ['warn', 'Pago recibido, en revisión', 'El negocio recibió un pago y lo está revisando.'],
    PENDIENTE: ['wait', 'Esperando pago', 'Autoriza el pago en la app de tu banco. Esta página se actualiza sola.'],
    CREANDO: ['wait', 'Preparando cobro', 'Un momento…'],
    EXPIRADO: ['bad', 'Cobro expirado', 'No se realizó ningún cargo por este cobro. Si tu banco muestra un cargo, conserva tu comprobante y contacta al negocio.'],
    ERROR: ['bad', 'Cobro no realizado', 'No se pudo crear este cobro y no se realizó ningún cargo.'],
  };
  app.get('/r/:token', (req, res) => {
    const c = /^[0-9a-f]{32}$/.test(req.params.token) && db.prepare('SELECT * FROM charges WHERE token = ?').get(req.params.token);
    if (!c) return res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><title>No encontrado</title><p>Recibo no encontrado.</p>');
    const [clase, titulo, texto] = TITULOS[c.status];
    const fila = (k, v) => v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : '';
    res.type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${['PENDIENTE', 'CREANDO'].includes(c.status) ? '<meta http-equiv="refresh" content="5">' : ''}<title>Recibo ${String(c.id).padStart(6, '0')}</title>
<link rel="stylesheet" href="/app.css"><main class="recibo"><p class="negocio">${esc(cfg.negocio)}</p>
<h1 class="estado ${clase}">${esc(titulo)}</h1><p>${esc(texto)}</p><p class="monto">${esc(cobros.dinero(c.amount_cents))}</p>
<dl>${fila('Folio', String(c.id).padStart(6, '0'))}${fila('Concepto', c.concept)}${fila('Creado', fechaFmt(c.created_at))}
${fila('Pagado', c.paid_at ? fechaFmt(c.paid_at) : '')}${fila('Clave de rastreo', c.tracking_key)}${fila('Método', c.tipo === 'qr' ? 'CoDi · QR' : 'CoDi · notificación push')}</dl>
<p class="aviso">Comprobante informativo. El comprobante bancario oficial es el que emite tu banco.</p>
<button id="imprimir" class="sec">Imprimir</button>
<footer class="pie">Zenbill · <a href="/privacidad.html">Aviso de privacidad</a></footer></main><script src="/recibo.js"></script></html>`);
  });

  app.get('/salud', (req, res) => res.json({ ok: true }));
  app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'ignore' }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'No existe' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[error]', err);
    res.status(500).json({ error: 'Error interno' });
  });

  const timer = setInterval(() => cobros.ciclo().catch(e => console.error('[ciclo]', e.message)), cfg.sondeoMs);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  return { app, db, cobros, detener: () => { clearInterval(timer); db.close(); } };
}

if (require.main === module) {
  const cfg = cargarConfig();
  if (!cfg.peyKey) { console.error('Falta PEY_API_KEY en el archivo .env (copia .env.example a .env)'); process.exit(1); }
  const { app, db } = crearApp(cfg);
  // Hostings sin terminal: las variables ADMIN_* y DEMO_* son la fuente de verdad de esas dos cuentas.
  // Se crean si no existen y, si ya existen con otra contraseña, se actualizan para que coincidan.
  for (const [pref, rol] of [['ADMIN', 'admin'], ['DEMO', 'cajero']]) {
    const u = (process.env[pref + '_USER'] || '').toLowerCase().trim(), p = process.env[pref + '_PASSWORD'] || '';
    if (!u && !p) continue;
    if (!/^[a-z0-9._-]{3,32}$/.test(u)) { console.error(`✖ ${pref}_USER inválido: solo letras minúsculas, números, punto, guion y guion bajo (3-32 caracteres; sin @ ni espacios). Cuenta NO creada.`); continue; }
    if (p.length < 10) { console.error(`✖ ${pref}_PASSWORD debe tener al menos 10 caracteres (tiene ${p.length}). Cuenta NO creada.`); continue; }
    const ex = db.prepare('SELECT * FROM users WHERE username = ?').get(u);
    if (!ex) {
      db.prepare('INSERT INTO users (username, pass_hash, role, created_at) VALUES (?,?,?,?)').run(u, A.hashPassword(p), rol, Date.now());
      console.log(`✔ Usuario "${u}" (${rol}) creado desde variables de entorno.`);
    } else if (ex.role !== rol) {
      console.error(`✖ El usuario "${u}" ya existe con rol ${ex.role}; usa otro nombre en ${pref}_USER.`);
    } else if (!A.verificarPassword(p, ex.pass_hash) || !ex.active) {
      db.prepare('UPDATE users SET pass_hash = ?, active = 1 WHERE id = ?').run(A.hashPassword(p), ex.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(ex.id);
      console.log(`✔ Usuario "${u}" (${rol}): contraseña actualizada desde las variables de entorno.`);
    } else console.log(`✔ Usuario "${u}" (${rol}) ya existe y coincide con las variables.`);
  }
  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) console.warn('⚠ No hay usuarios. Crea el primer administrador con: npm run crear-admin');
  if (!cfg.webhookSecret) console.warn('ℹ Sin PEY_WEBHOOK_SECRET: los pagos se confirman por consulta periódica a pey (funciona, pero con unos segundos de retraso).');
  if (!cfg.cookieSecure) console.warn('ℹ COOKIE_SECURE=false: en producción usa HTTPS y pon COOKIE_SECURE=true.');
  app.listen(cfg.port, () => console.log(`Listo en http://localhost:${cfg.port}`));
}
module.exports = { crearApp };
