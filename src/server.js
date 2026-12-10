'use strict';
// alsim-relay — WS + REST: só roteia mensagens por sala, nunca simula.
// Bind padrão 127.0.0.1 (API temporária local). Ver PLANO-bridge-api-client-side.md §4.1.
// Hospedagem: HOST/PORT/ALLOW_ORIGINS via env ou .env (ver DEPLOY.md).
const http = require('http');
const { WebSocketServer } = require('ws');
const { createHttpHandler } = require('./http');
const { isOriginAllowed, isNonLocalHost, getPort, getHost } = require('./config');

const PORT = getPort();
const HOST = getHost();
const PROTO_VERSION = 1;

/** roomId -> { sim: ws|null, controls: Set<ws>, lastState: object|null, pending: Map<id, fn> } */
const rooms = new Map();

function getRoom(id, create) {
  let r = rooms.get(id);
  if (!r && create) {
    r = { sim: null, controls: new Set(), lastState: null, pending: new Map() };
    rooms.set(id, r);
  }
  return r || null;
}

function isEnvelope(m) {
  return !!m && typeof m === 'object' &&
    m.v === PROTO_VERSION &&
    typeof m.id === 'string' && m.id.length > 0 &&
    typeof m.type === 'string' &&
    typeof m.room === 'string';
}

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function err(req, code, message) {
  return { v: PROTO_VERSION, id: req.id, type: 'error', room: req.room, payload: { code, message: message || code } };
}

function welcome(roomId) {
  const r = getRoom(roomId, false);
  return {
    v: PROTO_VERSION, id: 'w-' + Math.random().toString(36).slice(2), type: 'welcome', room: roomId,
    payload: { peers: { sim: !!(r && r.sim), controls: r ? r.controls.size : 0 } }
  };
}

function broadcastPeers(roomId) {
  const r = getRoom(roomId, false);
  if (!r) return;
  const w = JSON.stringify(welcome(roomId));
  if (r.sim && r.sim.readyState === r.sim.OPEN) r.sim.send(w);
  r.controls.forEach(c => { if (c.readyState === c.OPEN) c.send(w); });
}

function dropFromRoom(ws) {
  const roomId = ws._room;
  if (!roomId) return;
  const r = getRoom(roomId, false);
  if (!r) return;
  let changed = false;
  if (r.sim === ws) { r.sim = null; r.lastState = null; changed = true; }
  if (r.controls.delete(ws)) changed = true;
  // pendências de quem saiu morrem junto (callbacks ignoram ws fechado)
  if (r.controls.size === 0 && !r.sim) rooms.delete(roomId);
  else if (changed) broadcastPeers(roomId);
}

function handleHello(ws, m) {
  const role = m.payload && m.payload.role;
  const roomId = m.room;
  if ((role !== 'sim' && role !== 'control') || !roomId) {
    send(ws, err(m, 'bad_envelope', 'hello exige payload.role sim|control e room'));
    return;
  }
  const r = getRoom(roomId, true);
  if (role === 'sim') {
    if (r.sim && r.sim !== ws && r.sim.readyState === r.sim.OPEN) {
      send(ws, err(m, 'sim_taken', 'já existe um simulador nesta sala'));
      return;
    }
    r.sim = ws;
  } else {
    r.controls.add(ws);
  }
  ws._room = roomId;
  ws._role = role;
  send(ws, welcome(roomId));
  broadcastPeers(roomId);
}

function fromControl(ws, r, m) {
  if (['set', 'get', 'step', 'run', 'reset'].indexOf(m.type) === -1) {
    send(ws, err(m, 'bad_envelope', 'control só envia set|get|step|run|reset'));
    return;
  }
  if (!r.sim || r.sim.readyState !== r.sim.OPEN) {
    send(ws, err(m, 'no_sim', 'nenhum simulador nesta sala'));
    return;
  }
  const raw = JSON.stringify(m);
  r.pending.set(m.id, (replyRaw) => {
    if (ws.readyState === ws.OPEN) ws.send(replyRaw);
  });
  r.sim.send(raw);
}

function fromSim(ws, r, m) {
  if (m.type === 'state') {
    r.lastState = m.payload;
    const waiter = r.pending.get(m.id);
    if (waiter) {
      r.pending.delete(m.id);
      waiter(JSON.stringify(m));
      return;
    }
    const raw = JSON.stringify(m);
    r.controls.forEach(c => { if (c.readyState === c.OPEN) c.send(raw); });
    return;
  }
  if (m.type === 'ack' || m.type === 'error') {
    const waiter = r.pending.get(m.id);
    if (waiter) {
      r.pending.delete(m.id);
      waiter(JSON.stringify(m));
    }
    return;
  }
  send(ws, err(m, 'bad_envelope', 'sim só envia state|ack|error'));
}

const server = http.createServer(createHttpHandler({
  getRoom,
  // encaminha um msg REST/WS como se viesse de um control anônimo; resolve com a resposta do sim
  forward(roomId, msg) {
    const r = getRoom(roomId, false);
    if (!r || !r.sim || r.sim.readyState !== r.sim.OPEN) {
      return Promise.reject({ code: 'no_sim', message: 'nenhum simulador nesta sala' });
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        r.pending.delete(msg.id);
        reject({ code: 'timeout', message: 'sem resposta do simulador em 2000ms' });
      }, 2000);
      r.pending.set(msg.id, (raw) => {
        clearTimeout(timer);
        try {
          const reply = JSON.parse(raw);
          if (reply.type === 'error') reject(reply.payload);
          else resolve(reply.payload);
        } catch (e) { reject({ code: 'bad_reply', message: 'resposta inválida do simulador' }); }
      });
      r.sim.send(JSON.stringify(msg));
    });
  }
}));

const wss = new WebSocketServer({
  server,
  // checagem de Origin no upgrade (mesma regra do CORS REST)
  verifyClient: (info, cb) => cb(isOriginAllowed(info.origin))
});

wss.on('connection', (ws) => {
  ws._room = null;
  ws._role = null;

  ws.on('message', (data) => {
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) {
      send(ws, err({ id: 'x', room: '' }, 'bad_envelope', 'JSON inválido'));
      return;
    }
    if (!isEnvelope(m)) {
      send(ws, err(m && m.id ? m : { id: 'x', room: '' }, 'bad_version', 'envelope inválido ou versão diferente de ' + PROTO_VERSION));
      return;
    }
    if (m.type === 'hello') { handleHello(ws, m); return; }
    if (!ws._room || m.room !== ws._room) {
      send(ws, err(m, 'bad_envelope', 'envie hello primeiro'));
      return;
    }
    const r = getRoom(ws._room, false);
    if (!r) { send(ws, err(m, 'no_peer', 'sala encerrada')); return; }
    if (ws._role === 'sim') fromSim(ws, r, m);
    else fromControl(ws, r, m);
  });

  ws.on('close', () => dropFromRoom(ws));
  ws.on('error', () => dropFromRoom(ws));
});

server.listen(PORT, HOST, () => {
  console.log(`alsim-relay em http://${HOST}:${PORT} (WS + REST)`);
  if (isNonLocalHost() && !(process.env.ALLOW_ORIGINS || '').trim()) {
    console.warn('[aviso] HOST não-local sem ALLOW_ORIGINS — só clientes sem Origin (ou localhost) passam. ' +
      'Defina ALLOW_ORIGINS=https://seusite.com,... no .env para liberar o navegador.');
  }
});
