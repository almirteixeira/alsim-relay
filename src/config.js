'use strict';
// Configuração do alsim-relay: .env opcional + regra de origens (CORS/WS).
// Variáveis: PORT, HOST, ALLOW_ORIGINS (lista separada por vírgula, ou *)
const fs = require('fs');
const path = require('path');

function loadDotEnv() {
  try {
    const p = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(p)) return;
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line) => {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) return;
      let v = m[2];
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(m[1] in process.env)) process.env[m[1]] = v; // env real tem prioridade
    });
  } catch (e) { /* .env opcional */ }
}

loadDotEnv();

function isLocalhost(origin) {
  try {
    const u = new URL(origin);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch (e) { return false; }
}

function explicitOrigins() {
  return (process.env.ALLOW_ORIGINS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Origem permitida em CORS e no upgrade WS.
 * - sem Origin (curl, clientes Node) → sempre ok
 * - ALLOW_ORIGINS=* → tudo
 * - localhost sempre ok (dev local)
 * - caso contrário: só a lista explícita de ALLOW_ORIGINS
 */
function isOriginAllowed(origin) {
  if (!origin) return true;
  const list = explicitOrigins();
  if (list.includes('*')) return true;
  if (list.includes(origin)) return true;
  return isLocalhost(origin);
}

function isNonLocalHost() {
  const host = process.env.HOST || '127.0.0.1';
  return host !== '127.0.0.1' && host !== 'localhost' && host !== '::1';
}

module.exports = {
  loadDotEnv,
  isOriginAllowed,
  isNonLocalHost,
  getPort: () => Number(process.env.PORT || 8787),
  getHost: () => process.env.HOST || '127.0.0.1'
};
