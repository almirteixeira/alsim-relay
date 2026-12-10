'use strict';
// Fachada REST do alsim-relay (§4.1 do plano): fetch de verdade para quem não quer WS.
// Também serve os scripts do alsim-bridge em /bridge/<arquivo> (whitelist).
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const ROOM_RE = /^[A-Za-z0-9_\-]{4,64}$/;
const BODY_LIMIT = 64 * 1024;
const PROTO_VERSION = 1;
const BRIDGE_DIR = process.env.BRIDGE_DIR || path.join(__dirname, '..', '..', 'alsim-bridge');
const BRIDGE_FILES = new Set(['protocolo.js', 'alsim-client.js', 'alsim-bridge.js']);
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

let restSeq = 0;
function restId() {
  restSeq = (restSeq + 1) % 1e9;
  return 'r' + Date.now().toString(36) + '-' + restSeq;
}

function isLocalOrigin(req) {
  const o = req.headers.origin;
  return !!o && LOCAL_ORIGIN.test(o);
}

function setCors(req, res) {
  if (isLocalOrigin(req)) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT) { reject({ code: 'body_too_large' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject({ code: 'bad_json' }); }
    });
    req.on('error', reject);
  });
}

function serveBridge(res, name) {
  if (!BRIDGE_FILES.has(name)) { json(res, 404, { error: 'not_found' }); return; }
  const file = path.join(BRIDGE_DIR, name);
  fs.readFile(file, (e, buf) => {
    if (e) { json(res, 404, { error: 'bridge_unavailable', hint: 'BRIDGE_DIR=' + BRIDGE_DIR }); return; }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(buf);
  });
}

function setMsg(roomId, payload) {
  return { v: PROTO_VERSION, id: restId(), type: 'set', room: roomId, payload };
}

function getMsg(roomId, pathStr) {
  return { v: PROTO_VERSION, id: restId(), type: 'get', room: roomId, payload: { path: pathStr } };
}

function createHttpHandler(api) {
  return function handler(req, res) {
    setCors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    const u = new URL(req.url, 'http://localhost');

    // scripts do bridge: /bridge/alsim-bridge.js etc.
    if (u.pathname.startsWith('/bridge/')) {
      serveBridge(res, u.pathname.slice('/bridge/'.length));
      return;
    }

    if (u.pathname === '/' && req.method === 'GET') {
      json(res, 200, { service: 'alsim-relay', ws: true, rest: ['/api/:room/health', '/api/:room/state', '/api/:room/inputs', '/api/:room/param'] });
      return;
    }

    const m = u.pathname.match(/^\/api\/([^/]+)\/(health|state|inputs|param)$/);
    if (!m) { json(res, 404, { error: 'not_found' }); return; }
    const roomId = decodeURIComponent(m[1]);
    const action = m[2];
    if (!ROOM_RE.test(roomId)) { json(res, 400, { error: 'bad_room' }); return; }

    (async () => {
      if (action === 'health' && req.method === 'GET') {
        const r = api.getRoom(roomId, false);
        json(res, 200, { room: roomId, simConnected: !!(r && r.sim), controls: r ? r.controls.size : 0, hasState: !!(r && r.lastState) });
        return;
      }
      if (action === 'state' && req.method === 'GET') {
        const r = api.getRoom(roomId, false);
        if (!r || !r.lastState) { json(res, 404, { error: 'no_state' }); return; }
        json(res, 200, r.lastState);
        return;
      }
      if (action === 'inputs' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) { json(res, 400, { error: 'bad_body', hint: 'JSON objeto, ex.: {"u": 0.7}' }); return; }
        const payload = await api.forward(roomId, setMsg(roomId, { inputs: body }));
        json(res, 200, { ok: true, reply: payload });
        return;
      }
      if (action === 'param' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body || typeof body.path !== 'string' || !('value' in body)) { json(res, 400, { error: 'bad_body', hint: 'JSON {"path":"param:<bloco>.<chave>","value":1}' }); return; }
        const payload = await api.forward(roomId, setMsg(roomId, { path: body.path, value: body.value }));
        json(res, 200, { ok: true, reply: payload });
        return;
      }
      json(res, 405, { error: 'method_not_allowed' });
    })().catch((e) => {
      const code = e && e.code ? e.code : 'internal';
      const status = code === 'no_sim' ? 409 : code === 'timeout' ? 504 : 400;
      json(res, status, { error: code, message: e && e.message });
    });
  };
}

module.exports = { createHttpHandler };
