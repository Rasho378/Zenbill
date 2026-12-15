const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { crearApp } = require('../server');
const { firmar } = require('../lib/webhook');
const { hashPassword } = require('../lib/auth');

const SECRETO = 'whsec_' + Buffer.from('secreto-de-prueba-32-bytes-aaaaaaa').toString('base64');

// --- pey simulado ---
function peyFalso() {
  const estado = { qrs: new Map(), txs: new Map(), falla: null, n: 0 };
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', d => raw += d); req.on('end', () => {
      const out = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== 'Bearer KEY') return out(401, { error: { message: 'no auth' } });
      if (estado.falla) return out(estado.falla, { error: { message: 'falla simulada', type: 'X', requestId: 'req-1' } });
      const body = raw ? JSON.parse(raw) : {};
      if (req.url === '/codi/qr') { const id = 'IDC' + (++estado.n); estado.qrs.set(id, { items: [], body }); return out(201, { id, qrString: `{"IDC":"${id}"}` }); }
      if (req.url === '/codi/pn') { const id = 'TX' + (++estado.n); estado.txs.set(id, { body }); return out(200, { transactionId: id, codiId: '1' }); }
      let m;
      if ((m = req.url.match(/^\/transaction\/codi\/qr\/(.+)$/))) return out(200, { items: estado.qrs.get(m[1])?.items || [] });
      if ((m = req.url.match(/^\/transaction\/(.+)$/))) return out(200, estado.txs.get(m[1])?.pago || { id: m[1], status: 'PENDING' });
      out(404, {});
    });
  });
  return new Promise(r => srv.listen(0, () => r({ srv, estado, url: 'http://127.0.0.1:' + srv.address().port })));
}

async function montar() {
  const p = await peyFalso();
  const cfg = { port: 0, peyKey: 'KEY', peyBase: p.url, webhookSecret: SECRETO, dbPath: ':memory:', negocio: 'Test', zona: 'America/Tijuana',
    maxCents: 100000, expiraSeg: 600, cookieSecure: false, trustProxy: false, sondeoMs: 3600000 };
  const a = crearApp(cfg);
  const now = Date.now();
  const ins = a.db.prepare('INSERT INTO users (username, pass_hash, role, created_at) VALUES (?,?,?,?)');
  ins.run('admin', hashPassword('admin-password-1'), 'admin', now);
  ins.run('ana', hashPassword('cajera-password-1'), 'cajero', now);
  ins.run('beto', hashPassword('cajero-password-2'), 'cajero', now);
  const srv = await new Promise(r => { const s = a.app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const cli = async (user, pass) => {
    let cookie = '';
    const f = async (ruta, { metodo = 'GET', body, headers = {}, raw } = {}) => {
      const r = await fetch(base + ruta, { method: metodo, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie, ...headers }, body: raw ?? (body && JSON.stringify(body)) });
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = null; }
      return { status: r.status, json: j, texto: t, headers: r.headers };
    };
    if (user) { const l = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: user, password: pass }) });
      assert.equal(l.status, 200); cookie = l.headers.get('set-cookie').split(';')[0]; }
    return f;
  };
  const webhook = (f, evento, { id = 'wh_' + Math.random(), firma = true } = {}) => {
    const raw = JSON.stringify(evento), ts = String(Math.floor(Date.now() / 1000));
    return f('/webhooks/pey', { metodo: 'POST', raw, headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': firma ? firmar(SECRETO, id, ts, raw) : 'v1,AAAA' } });
  };
  const cerrar = () => { a.detener(); srv.close(); p.srv.close(); };
  return { a, p, cli, webhook, cerrar };
}

test('flujo QR: crear, webhook, idempotencia, recibo', async t => {
  const S = await montar(); t.after(S.cerrar);
  const ana = await S.cli('ana', 'cajera-password-1'), anon = await S.cli();
  const r = await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '150.50', concepto: 'Pedido 1', clave: 'clave-unica-1' } });
  assert.equal(r.status, 201); assert.equal(r.json.estado, 'PENDIENTE'); assert.match(r.json.qrImagen, /^data:image\/png;base64,/);
  const otra = await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '150.50', concepto: 'Pedido 1', clave: 'clave-unica-1' } });
  assert.equal(otra.json.id, r.json.id, 'misma clave = mismo cobro');
  assert.equal(S.p.estado.n, 1, 'pey solo recibió un cobro');
  // pey recibió numRef, monto y expiración correctos
  const enviado = S.p.estado.qrs.get('IDC1').body;
  assert.equal(enviado.amount, 150.5); assert.equal(enviado.expiration, 600); assert.equal(enviado.numRef, String(r.json.id));

  const ev = { type: 'codi.qr.payment_received', amount: 150.5, codiQrId: 'IDC1', transactionId: 'T1', datePaid: Math.floor(Date.now() / 1000), numRef: String(r.json.id) };
  assert.equal((await S.webhook(anon, ev, { id: 'w1' })).status, 200);
  assert.equal((await S.webhook(anon, ev, { id: 'w1' })).status, 200, 'webhook repetido se acepta sin duplicar');
  assert.equal((await ana('/api/cobros/' + r.json.id)).json.estado, 'PAGADO');
  assert.equal(S.a.db.prepare('SELECT COUNT(*) n FROM payments').get().n, 1);
  const rec = await anon('/r/' + r.json.token);
  assert.equal(rec.status, 200); assert.match(rec.texto, /Pago recibido/); assert.match(rec.texto, /150\.50/);
  assert.equal((await anon('/r/' + 'a'.repeat(32))).status, 404);
});

test('webhook: firma inválida rechazada, pago doble y monto distinto marcados', async t => {
  const S = await montar(); t.after(S.cerrar);
  const ana = await S.cli('ana', 'cajera-password-1'), anon = await S.cli();
  const c = (await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '100', concepto: 'A' } })).json;
  const ev = { type: 'codi.qr.payment_received', amount: 100, codiQrId: 'IDC1', transactionId: 'T1', datePaid: 1 };
  assert.equal((await S.webhook(anon, ev, { firma: false })).status, 400);
  assert.equal((await ana('/api/cobros/' + c.id)).json.estado, 'PENDIENTE', 'sin firma válida no se marca pagado');
  await S.webhook(anon, ev); await S.webhook(anon, { ...ev, transactionId: 'T2' });
  const v = (await ana('/api/cobros/' + c.id)).json;
  assert.equal(v.estado, 'PAGADO'); assert.equal(v.requiereRevision, true); assert.match(v.notaRevision, /devolución/);
  const c2 = (await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '200', concepto: 'B' } })).json;
  await S.webhook(anon, { ...ev, codiQrId: 'IDC2', transactionId: 'T3', amount: 20 });
  assert.equal((await ana('/api/cobros/' + c2.id)).json.estado, 'REVISION');
});

test('push + conciliación por consulta + expiración', async t => {
  const S = await montar(); t.after(S.cerrar);
  const ana = await S.cli('ana', 'cajera-password-1');
  const p = (await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'push', monto: '50', concepto: 'Push', telefono: '6641234567' } })).json;
  assert.equal(p.telefonoUlt4, '4567'); assert.equal(p.qrImagen, undefined);
  S.p.estado.txs.get('TX1').pago = { id: 'TX1', status: 'PAID', amount: 50, datePaid: Math.floor(Date.now() / 1000), metadata: { trackingKey: 'RAST123' } };
  await S.a.cobros.ciclo();
  const v = (await ana('/api/cobros/' + p.id)).json;
  assert.equal(v.estado, 'PAGADO'); assert.equal(v.claveRastreo, 'RAST123');
  const q = (await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '10', concepto: 'Vence' } })).json;
  S.a.db.prepare('UPDATE charges SET expires_at = ?, last_check_at = NULL WHERE id = ?').run(Date.now() - 200000, q.id);
  await S.a.cobros.ciclo();
  assert.equal((await ana('/api/cobros/' + q.id)).json.estado, 'EXPIRADO');
});

test('validaciones y errores de pey', async t => {
  const S = await montar(); t.after(S.cerrar);
  const ana = await S.cli('ana', 'cajera-password-1');
  const post = body => ana('/api/cobros', { metodo: 'POST', body });
  for (const monto of ['0', '-5', 'abc', '10.999', '1000.01', '', '1e3']) assert.equal((await post({ tipo: 'qr', monto })).status, 400, 'monto ' + monto);
  assert.equal((await post({ tipo: 'push', monto: '5', telefono: '123' })).status, 400);
  assert.equal((await post({ tipo: 'otro', monto: '5' })).status, 400);
  S.p.estado.falla = 500;
  const e = await post({ tipo: 'qr', monto: '5', concepto: 'x' });
  assert.equal(e.status, 502); assert.ok(!/falla simulada/.test(e.json.error), 'no se filtra el error interno');
  const hist = (await ana('/api/cobros')).json;
  assert.equal(hist[0].estado, 'ERROR', 'el fallo queda registrado en el historial');
  S.p.estado.falla = 429; assert.equal((await post({ tipo: 'qr', monto: '5' })).status, 429);
});

test('roles y sesiones: cajero no ve lo de otros ni administra; sin login nada', async t => {
  const S = await montar(); t.after(S.cerrar);
  const ana = await S.cli('ana', 'cajera-password-1'), beto = await S.cli('beto', 'cajero-password-2'), adm = await S.cli('admin', 'admin-password-1'), anon = await S.cli();
  const c = (await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '10', concepto: 'privado' } })).json;
  assert.equal((await beto('/api/cobros/' + c.id)).status, 404);
  assert.equal((await beto('/api/cobros?todos=1')).json.length, 0, 'cajero no puede pedir "todos"');
  assert.equal((await adm('/api/cobros?todos=1')).json.length, 1);
  for (const ruta of ['/api/admin/usuarios', '/api/admin/revision', '/api/admin/auditoria', '/api/admin/exportar.csv']) {
    assert.equal((await ana(ruta)).status, 403, ruta); assert.equal((await anon(ruta)).status, 401, ruta); assert.equal((await adm(ruta)).status, 200, ruta);
  }
  assert.equal((await anon('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '1' } })).status, 401);
  assert.equal((await anon('/api/yo')).status, 401);
  // CSRF: otro origen y contenido no JSON
  assert.equal((await ana('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '1' }, headers: { Origin: 'https://malo.example' } })).status, 403);
  assert.equal((await ana('/api/cobros', { metodo: 'POST', raw: 'tipo=qr', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  // admin crea y desactiva usuarios
  assert.equal((await adm('/api/admin/usuarios', { metodo: 'POST', body: { usuario: 'nuevo', password: 'corta', rol: 'cajero' } })).status, 400);
  assert.equal((await adm('/api/admin/usuarios', { metodo: 'POST', body: { usuario: 'nuevo', password: 'password-larga-1', rol: 'cajero' } })).status, 201);
  const id = (await adm('/api/admin/usuarios')).json.find(u => u.username === 'beto').id;
  await adm(`/api/admin/usuarios/${id}/activo`, { metodo: 'POST', body: { activo: false } });
  assert.equal((await beto('/api/yo')).status, 401, 'al desactivar se cierran sus sesiones');
});

test('login: bloqueo por intentos, cookie segura, CSV sin inyección, cabeceras', async t => {
  const S = await montar(); t.after(S.cerrar);
  const anon = await S.cli();
  const intentar = () => anon('/api/login', { metodo: 'POST', body: { usuario: 'ana', password: 'mal' } });
  for (let i = 0; i < 5; i++) assert.equal((await intentar()).status, 401);
  assert.equal((await intentar()).status, 429);
  const adm = await S.cli('admin', 'admin-password-1'), ana2 = await S.cli('beto', 'cajero-password-2');
  await ana2('/api/cobros', { metodo: 'POST', body: { tipo: 'qr', monto: '1', concepto: '=HYPERLINK("http://x")' } });
  const csv = (await adm('/api/admin/exportar.csv')).texto; assert.match(csv, /"'=HYPERLINK/);
  const l = await fetch(S.a && (await (async () => { const s = S.a.app.listen(0); await new Promise(r => s.once('listening', r)); t.after(() => s.close()); return 'http://127.0.0.1:' + s.address().port; })()) + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: 'admin', password: 'admin-password-1' }) });
  assert.match(l.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.match(l.headers.get('content-security-policy'), /default-src 'self'/);
});
