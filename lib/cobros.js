// Lógica de negocio: crear cobros, registrar pagos y conciliar con pey.
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const dinero = c => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(c / 100);
const aCents = n => Math.round(Number(n) * 100);
const errHttp = (status, message) => Object.assign(new Error(message), { status });

function crearCobros({ db, pey, cfg, auditar, log = console }) {
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const porId = id => db.prepare('SELECT * FROM charges WHERE id = ?').get(id);

  // ---------- Vista (lo que se le muestra al cajero / recibo) ----------
  function vista(c) {
    return {
      id: c.id, folio: String(c.id).padStart(6, '0'), token: c.token, tipo: c.tipo,
      monto: c.amount_cents / 100, concepto: c.concept, estado: c.status,
      creado: c.created_at, expira: c.expires_at, pagado: c.paid_at,
      claveRastreo: c.tracking_key, requiereRevision: !!c.needs_review, notaRevision: c.review_note,
      telefonoUlt4: c.phone_last4, cajeroId: c.user_id,
    };
  }
  async function vistaConQr(c) {
    const v = vista(c);
    if (c.tipo === 'qr' && c.status === 'PENDIENTE' && c.qr_string) {
      v.qrImagen = await QRCode.toDataURL(c.qr_string, { errorCorrectionLevel: 'M', margin: 2, width: 420 });
    }
    return v;
  }

  // ---------- Crear cobro ----------
  function mensajeAmable(e) {
    if (e.status === 429) return 'Se alcanzó el límite de la API de pey. Intenta de nuevo en unos minutos.';
    if (e.tipo === 'INVALID_STATE') return 'La cuenta de pey no tiene CoDi habilitado. Avisa al administrador.';
    if (e.ambiguo) return 'No hubo respuesta de pey. NO repitas el cobro todavía: revisa el Historial en un minuto.';
    return 'pey no pudo crear el cobro. Intenta de nuevo; si persiste, avisa al administrador.' +
      (e.requestId ? ` (ref. ${e.requestId})` : '');
  }

  async function crear({ user, tipo, monto, concepto, telefono, clave, ip }) {
    if (!['qr', 'push'].includes(tipo)) throw errHttp(400, 'Tipo de cobro inválido');
    const m = String(monto ?? '').trim();
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(m)) throw errHttp(400, 'Monto inválido: usa números con máximo 2 decimales');
    const cents = aCents(m);
    if (cents < 1) throw errHttp(400, 'El monto mínimo es $0.01');
    if (cents > cfg.maxCents) throw errHttp(400, `El monto máximo permitido es ${dinero(cfg.maxCents)}`);
    const texto = Array.from(String(concepto || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'Cobro').slice(0, 40).join('');
    if (tipo === 'push' && !/^\d{10}$/.test(String(telefono || ''))) throw errHttp(400, 'El celular debe tener 10 dígitos');
    if (clave != null && !/^[\w-]{8,64}$/.test(String(clave))) throw errHttp(400, 'Clave de operación inválida');

    // Idempotencia: si el navegador reintenta la misma operación, se devuelve el mismo cobro
    if (clave) {
      const previo = db.prepare('SELECT * FROM charges WHERE user_id = ? AND idem_key = ?').get(user.id, clave);
      if (previo) return previo;
    }
    const now = Date.now();
    const id = Number(db.prepare(`INSERT INTO charges
      (token, user_id, tipo, amount_cents, concept, phone_last4, status, idem_key, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(crypto.randomBytes(16).toString('hex'), user.id, tipo, cents, texto,
      tipo === 'push' ? String(telefono).slice(-4) : null, 'CREANDO', clave || null, now).lastInsertRowid);

    const numRef = String(((id - 1) % 9999999) + 1); // pey: referencia numérica de 1 a 7 dígitos
    const base = { amount: cents / 100, concept: texto, expiration: cfg.expiraSeg, numRef, metadata: { cobroId: String(id) } };
    try {
      if (tipo === 'qr') {
        const d = await pey.crearQr(base);
        if (!d.id || !d.qrString) throw Object.assign(new Error('Respuesta incompleta de pey'), { ambiguo: true });
        db.prepare("UPDATE charges SET pey_id=?, qr_string=?, status='PENDIENTE', expires_at=? WHERE id=? AND status='CREANDO'")
          .run(d.id, d.qrString, Date.now() + cfg.expiraSeg * 1000, id);
      } else {
        const d = await pey.crearPush({ ...base, phoneNumber: String(telefono) });
        if (!d.transactionId) throw Object.assign(new Error('Respuesta incompleta de pey'), { ambiguo: true });
        db.prepare("UPDATE charges SET pey_tx_id=?, status='PENDIENTE', expires_at=? WHERE id=? AND status='CREANDO'")
          .run(d.transactionId, Date.now() + cfg.expiraSeg * 1000, id);
      }
    } catch (e) {
      db.prepare("UPDATE charges SET status='ERROR', error=? WHERE id=? AND status='CREANDO'")
        .run(`${e.message}${e.requestId ? ' ref:' + e.requestId : ''}${e.ambiguo ? ' (sin confirmación)' : ''}`.slice(0, 300), id);
      auditar(user.id, 'cobro_error', `cobro ${id}: ${e.message}`, ip);
      throw errHttp(e.status === 429 ? 429 : 502, mensajeAmable(e));
    }
    auditar(user.id, 'cobro_creado', `cobro ${id} ${tipo} ${dinero(cents)}`, ip);
    return porId(id);
  }

  // ---------- Registrar pago (idempotente) ----------
  function registrarPago(chargeId, { txId, cents, paidAt, source }) {
    return tx(() => {
      if (db.prepare('SELECT 1 FROM payments WHERE tx_id = ?').get(txId)) return 'YA_REGISTRADO';
      const c = porId(chargeId);
      let flag = null, estado = c.status, nota = null;
      if (c.status === 'PAGADO' || c.status === 'REVISION') {
        flag = 'PAGO_DUPLICADO'; nota = `Llegó otro pago (${dinero(cents)}) a un cobro ya pagado. Requiere devolución manual.`;
      } else if (cents !== c.amount_cents) {
        flag = 'MONTO_DIFERENTE'; estado = 'REVISION';
        nota = `Se cobraron ${dinero(c.amount_cents)} pero llegaron ${dinero(cents)}.`;
      } else {
        estado = 'PAGADO';
        if (c.status === 'EXPIRADO' || c.status === 'ERROR') { flag = 'PAGO_TARDIO'; nota = `El pago llegó con el cobro en estado ${c.status}.`; }
      }
      db.prepare('INSERT INTO payments (tx_id, charge_id, amount_cents, paid_at, source, flag, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(txId, chargeId, cents, paidAt, source, flag, Date.now());
      db.prepare(`UPDATE charges SET status = ?, paid_at = COALESCE(paid_at, ?),
        needs_review = ?, review_note = CASE WHEN ? IS NULL THEN review_note ELSE COALESCE(review_note || ' | ', '') || ? END
        WHERE id = ?`).run(estado, paidAt, flag ? 1 : c.needs_review, nota, nota, chargeId);
      auditar(null, 'pago_registrado', `cobro ${chargeId} tx ${txId} ${dinero(cents)} ${source}${flag ? ' ' + flag : ''}`);
      return flag || 'OK';
    });
  }

  async function completarDatos(chargeId, txId) {
    try {
      const t = await pey.transaccion(txId);
      const rastreo = t?.metadata?.trackingKey;
      if (rastreo) db.prepare('UPDATE charges SET tracking_key = ? WHERE id = ?').run(String(rastreo), chargeId);
    } catch { /* es información extra: si falla, el pago ya quedó registrado */ }
  }

  const montoDe = t => aCents(t.amountBreakdown?.base ?? t.amount);
  const segMs = s => (Number(s) > 0 ? Number(s) * 1000 : Date.now());

  // ---------- Webhook ya verificado ----------
  async function alWebhook(webhookId, e) {
    const nuevo = db.prepare('INSERT OR IGNORE INTO webhook_events (id, type, received_at) VALUES (?,?,?)')
      .run(webhookId, e?.type || null, Date.now()).changes;
    if (!nuevo) return 'REPETIDO';
    if (!['codi.qr.payment_received', 'codi.pn.payment_received'].includes(e?.type) || !e.transactionId) return 'IGNORADO';
    const esQr = e.type === 'codi.qr.payment_received';
    let c = (esQr && e.codiQrId && db.prepare("SELECT * FROM charges WHERE tipo='qr' AND pey_id = ?").get(String(e.codiQrId)))
      || db.prepare('SELECT * FROM charges WHERE pey_tx_id = ?').get(String(e.transactionId));
    if (!c && /^\d{1,7}$/.test(String(e.numRef)) && e.numRef !== '0') { // último recurso (p. ej. cobro marcado ERROR por timeout)
      c = db.prepare('SELECT * FROM charges WHERE tipo = ? AND id = ? AND created_at > ?')
        .get(esQr ? 'qr' : 'push', Number(e.numRef), Date.now() - 86400000);
    }
    if (!c) { auditar(null, 'webhook_sin_cobro', `tx ${e.transactionId} monto ${e.amount}`); return 'SIN_COBRO'; }
    const r = registrarPago(c.id, { txId: String(e.transactionId), cents: aCents(e.amount), paidAt: segMs(e.datePaid), source: 'webhook' });
    completarDatos(c.id, String(e.transactionId));
    return r;
  }

  // ---------- Conciliación por consulta a pey (respaldo del webhook) ----------
  async function conciliar(c) {
    const d = c.tipo === 'qr' ? await pey.transaccionesDeQr(c.pey_id) : await pey.transaccion(c.pey_tx_id);
    for (const t of [].concat(d.items ?? d)) {
      if (t && t.status === 'PAID' && (t.id || t.transactionId)) {
        const txId = String(t.id || t.transactionId);
        registrarPago(c.id, { txId, cents: montoDe(t), paidAt: segMs(t.datePaid), source: 'consulta' });
        if (t.metadata?.trackingKey) db.prepare('UPDATE charges SET tracking_key = ? WHERE id = ?').run(String(t.metadata.trackingKey), c.id);
      }
    }
  }

  async function ciclo() {
    const ahora = Date.now();
    db.prepare("UPDATE charges SET status='ERROR', error='Sin respuesta de pey al crear' WHERE status='CREANDO' AND created_at < ?").run(ahora - 60000);
    const pendientes = db.prepare("SELECT * FROM charges WHERE status='PENDIENTE' AND (last_check_at IS NULL OR last_check_at < ?) ORDER BY id LIMIT 20").all(ahora - 8000);
    for (const c of pendientes) {
      db.prepare('UPDATE charges SET last_check_at = ? WHERE id = ?').run(ahora, c.id);
      try {
        await conciliar(c);
        // pey no avisa cuando un cobro vence: se da por expirado con 90 s de holgura
        if (porId(c.id).status === 'PENDIENTE' && ahora > c.expires_at + 90000) {
          db.prepare("UPDATE charges SET status='EXPIRADO' WHERE id = ? AND status='PENDIENTE'").run(c.id);
        }
      } catch (e) { log.warn?.(`[conciliar] cobro ${c.id}: ${e.message}`); }
    }
  }

  return { crear, vista, vistaConQr, porId, alWebhook, registrarPago, ciclo, dinero };
}
module.exports = { crearCobros, errHttp, dinero };
