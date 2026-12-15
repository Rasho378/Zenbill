const pos = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };

function cargarConfig(env = process.env) {
  return {
    port: pos(env.PORT, 3000),
    peyKey: env.PEY_API_KEY || '',
    peyBase: (env.PEY_BASE || 'https://api.pey.mx').replace(/\/$/, ''),
    webhookSecret: env.PEY_WEBHOOK_SECRET || '',
    dbPath: env.DB_PATH || './data/cobros.db',
    negocio: env.NEGOCIO_NOMBRE || 'Mi negocio',
    zona: env.ZONA_HORARIA || 'America/Mexico_City',
    maxCents: Math.round(pos(env.MAX_MONTO, 50000) * 100),
    expiraSeg: Math.max(360, Math.round(pos(env.COBRO_EXPIRA_SEG, 600))), // pey: mínimo 360 s
    cookieSecure: env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === 'true',
    sondeoMs: pos(env.SONDEO_MS, 5000),
  };
}
module.exports = { cargarConfig };
