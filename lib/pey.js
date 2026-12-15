class PeyError extends Error {
  constructor(msg, extra = {}) { super(msg); Object.assign(this, extra); }
}

function crearPey({ key, base, timeoutMs = 20000 }) {
  async function llamar(ruta, body) {
    let r;
    try {
      r = await fetch(base + ruta, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // En un POST no sabemos si pey alcanzó a crear el cobro: se marca como ambiguo.
      throw new PeyError('No se pudo contactar a pey', { ambiguo: true });
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      throw new PeyError(data.error?.message || `pey respondió ${r.status}`,
        { status: r.status, tipo: data.error?.type, requestId: data.error?.requestId });
    }
    return data;
  }
  const id = encodeURIComponent;
  return {
    crearQr: b => llamar('/codi/qr', b),
    crearPush: b => llamar('/codi/pn', b),
    transaccionesDeQr: idc => llamar('/transaction/codi/qr/' + id(idc)),
    transaccion: txId => llamar('/transaction/' + id(txId)),
  };
}
module.exports = { crearPey, PeyError };
