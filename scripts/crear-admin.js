// Uso: npm run crear-admin   (pide usuario y contraseña; la contraseña no se muestra)
const readline = require('node:readline');
const { cargarConfig } = require('../lib/config');
const { abrir, crearAuditoria } = require('../lib/db');
const { hashPassword } = require('../lib/auth');

function preguntar(texto, oculto) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (oculto) rl._writeToOutput = s => { if (s.includes(texto)) process.stdout.write(s); };
    rl.question(texto, r => { rl.close(); if (oculto) process.stdout.write('\n'); res(r); });
  });
}

(async () => {
  const cfg = cargarConfig();
  const db = abrir(cfg.dbPath);
  const usuario = (process.env.ADMIN_USER || await preguntar('Usuario administrador: ')).toLowerCase().trim();
  const pass = process.env.ADMIN_PASSWORD || await preguntar('Contraseña (mín. 10 caracteres): ', true);
  if (!/^[a-z0-9._-]{3,32}$/.test(usuario)) { console.error('Usuario inválido (3-32 caracteres: letras, números, . _ -)'); process.exit(1); }
  if (pass.length < 10) { console.error('La contraseña debe tener al menos 10 caracteres'); process.exit(1); }
  try {
    db.prepare('INSERT INTO users (username, pass_hash, role, created_at) VALUES (?,?,?,?)').run(usuario, hashPassword(pass), 'admin', Date.now());
    crearAuditoria(db)(null, 'admin_creado_por_consola', usuario);
    console.log(`Administrador "${usuario}" creado.`);
  } catch (e) { console.error(e.message.includes('UNIQUE') ? 'Ese usuario ya existe.' : e.message); process.exit(1); }
})();
