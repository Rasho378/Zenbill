// Verificación de firma "Standard Webhooks" (la que usa pey): HMAC-SHA256 de "id.timestamp.cuerpo"
const crypto = require('node:crypto');

function clave(secreto) { return Buffer.from(String(secreto).replace(/^whsec_/, ''), 'base64'); }

function firmar(secreto, id, ts, cuerpo) {
  return 'v1,' + crypto.createHmac('sha256', clave(secreto)).update(`${id}.${ts}.${cuerpo}`).digest('base64');
}

function verificar(secreto, headers, cuerpo, toleranciaSeg = 300) {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sig = headers['webhook-signature'];
  if (!id || !ts || !sig) throw new Error('Faltan cabeceras de firma');
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranciaSeg) throw new Error('Timestamp fuera de rango');
  const esperado = Buffer.from(firmar(secreto, id, ts, cuerpo).slice(3), 'base64');
  for (const parte of String(sig).split(' ')) {
    const [v, b64] = parte.split(',');
    if (v !== 'v1' || !b64) continue;
    const recibido = Buffer.from(b64, 'base64');
    if (recibido.length === esperado.length && crypto.timingSafeEqual(recibido, esperado)) return id;
  }
  throw new Error('Firma inválida');
}
module.exports = { verificar, firmar };
