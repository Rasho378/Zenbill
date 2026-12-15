const crypto = require('node:crypto');

const SESION_MS = 8 * 3600 * 1000;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
const DUMMY = hashPassword('relleno-para-igualar-tiempos');

function verificarPassword(pw, guardado) {
  const [alg, saltHex, keyHex] = String(guardado).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const esperado = Buffer.from(keyHex, 'hex');
  const real = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), esperado.length);
  return crypto.timingSafeEqual(real, esperado);
}

function crearSesion(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)')
    .run(sha(token), userId, Date.now() + SESION_MS);
  return token;
}

function leerCookie(req, nombre) {
  for (const p of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = p.trim().split('=');
    if (k === nombre) return v.join('=');
  }
  return null;
}

function usuarioDeSesion(db, req) {
  const token = leerCookie(req, 'sid');
  if (!token) return null;
  return db.prepare(`SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`).get(sha(token), Date.now()) || null;
}

function cerrarSesion(db, req) {
  const token = leerCookie(req, 'sid');
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
}

// Límite de intentos de login: 5 fallos por usuario+IP -> bloqueo de 15 min (en memoria)
function crearLimitador(max = 5, ventanaMs = 15 * 60 * 1000) {
  const intentos = new Map();
  return {
    bloqueado(clave) {
      const r = intentos.get(clave);
      if (!r) return false;
      if (Date.now() > r.hasta) { intentos.delete(clave); return false; }
      return r.n >= max;
    },
    fallo(clave) {
      const r = intentos.get(clave) || { n: 0, hasta: Date.now() + ventanaMs };
      r.n++; intentos.set(clave, r);
    },
    ok(clave) { intentos.delete(clave); },
  };
}

module.exports = { hashPassword, verificarPassword, DUMMY, crearSesion, usuarioDeSesion, cerrarSesion, crearLimitador, SESION_MS };
