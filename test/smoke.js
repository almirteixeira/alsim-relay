'use strict';
// Smoke test do alsim-relay: sobe o server, simula um sim + um control + REST.
// Uso: node test/smoke.js  (exige o relay compilável sem --experimental)
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const PORT = 8791;
const ROOM = 'smoke01';
const URL = `ws://127.0.0.1:${PORT}`;

function assert(cond, msg) {
  if (!cond) { console.error('FALHOU:', msg); process.exitCode = 1; throw new Error(msg); }
  console.log('ok:', msg);
}

function once(ws, type, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout esperando ' + type)), timeoutMs);
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === type) { clearTimeout(t); ws.off('message', onMsg); resolve(m); }
    };
    ws.on('message', onMsg);
  });
}

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function post(pathname, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let buf = '';
      res.on('data', (c) => buf += c);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(buf || '{}') }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

function get(pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: pathname }, (res) => {
      let buf = '';
      res.on('data', (c) => buf += c);
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(buf || '{}') }));
    }).on('error', reject);
  });
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stderr.on('data', (d) => process.stderr.write(d));

  // espera o bind
  for (let i = 0; i < 50; i++) {
    try { await get('/'); break; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }

  try {
    // 1. sim entra na sala
    const sim = await connect();
    sim.send(JSON.stringify({ v: 1, id: 'h1', type: 'hello', room: ROOM, payload: { role: 'sim' } }));
    const w1 = await once(sim, 'welcome');
    assert(w1.payload.peers.sim === true, 'welcome do sim mostra peers.sim=true');

    // 2. segundo sim rejeitado
    const sim2 = await connect();
    sim2.send(JSON.stringify({ v: 1, id: 'h2', type: 'hello', room: ROOM, payload: { role: 'sim' } }));
    const e2 = await once(sim2, 'error');
    assert(e2.payload.code === 'sim_taken', 'segundo sim recebe sim_taken');
    sim2.close();

    // 3. control entra
    const ctl = await connect();
    ctl.send(JSON.stringify({ v: 1, id: 'h3', type: 'hello', room: ROOM, payload: { role: 'control' } }));
    const w3 = await once(ctl, 'welcome');
    assert(w3.payload.peers.controls >= 1, 'welcome do control mostra controls>=1');

    // 4. control → set; sim recebe e responde ack com mesmo id
    const setPromise = once(ctl, 'ack');
    const setMsg = { v: 1, id: 'set1', type: 'set', room: ROOM, payload: { inputs: { u: 0.5 } } };
    ctl.send(JSON.stringify(setMsg));
    const simSet = await once(sim, 'set');
    assert(simSet.payload.inputs.u === 0.5, 'sim recebeu set com inputs.u=0.5');
    sim.send(JSON.stringify({ v: 1, id: simSet.id, type: 'ack', room: ROOM, payload: { ok: true } }));
    const ack = await setPromise;
    assert(ack.id === 'set1', 'ack correlacionado com id do pedido');

    // 5. sim publica state → control recebe (broadcast)
    const statePromise = once(ctl, 'state');
    sim.send(JSON.stringify({ v: 1, id: 'st9', type: 'state', room: ROOM, payload: { t: 1.23, outputs: { theta: 0.1 } } }));
    const st = await statePromise;
    assert(st.payload.outputs.theta === 0.1, 'control recebeu state broadcast');

    // 6. REST: health + state (cache) + inputs (encaminha e aguarda ack)
    const health = await get(`/api/${ROOM}/health`);
    assert(health.body.simConnected === true, 'REST health simConnected=true');

    const stateRest = await get(`/api/${ROOM}/state`);
    assert(stateRest.body.t === 1.23, 'REST state devolve cache t=1.23');

    // sim responde o set do REST
    const restSetPromise = once(sim, 'set');
    const restPost = post(`/api/${ROOM}/inputs`, { u: 0.9 });
    const restSimSet = await restSetPromise;
    assert(restSimSet.payload.inputs.u === 0.9, 'REST inputs encaminhou u=0.9');
    sim.send(JSON.stringify({ v: 1, id: restSimSet.id, type: 'ack', room: ROOM, payload: { ok: true } }));
    const restRes = await restPost;
    assert(restRes.status === 200 && restRes.body.ok === true, 'REST inputs respondeu 200 {ok:true}');

    // 7. set sem sim → 409 (fecha o sim antes)
    sim.close();
    await new Promise(r => setTimeout(r, 150));
    const healthDown = await get(`/api/${ROOM}/health`);
    assert(healthDown.body.simConnected === false, 'após sim.close, health simConnected=false');

    // 8. control sem sim recebe no_sim
    const noSimPromise = once(ctl, 'error');
    ctl.send(JSON.stringify({ v: 1, id: 'set2', type: 'set', room: ROOM, payload: { inputs: { u: 1 } } }));
    const noSim = await noSimPromise;
    assert(noSim.payload.code === 'no_sim', 'control sem sim recebe no_sim');

    // 9. arquivo do bridge servido em /bridge/
    const bridgeJs = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: PORT, path: '/bridge/alsim-bridge.js' }, (res) => {
        let buf = '';
        res.on('data', (c) => buf += c);
        res.on('end', () => resolve({ status: res.statusCode, len: buf.length }));
      }).on('error', reject);
    });
    // alsim-bridge.js ainda não existe (F3) → 404 bridge_unallowed é aceitável; protocolo.js deve existir
    const protoJs = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: PORT, path: '/bridge/protocolo.js' }, (res) => {
        let buf = '';
        res.on('data', (c) => buf += c);
        res.on('end', () => resolve({ status: res.statusCode, len: buf.length }));
      }).on('error', reject);
    });
    assert(protoJs.status === 200 && protoJs.len > 100, '/bridge/protocolo.js servido (200)');
    assert(bridgeJs.status === 404 || bridgeJs.status === 200, '/bridge/alsim-bridge.js responde (404 até F3)');

    // 10. CORS: origem localhost liberada; origem estranha sem header ACAO
    const corsLocal = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: `/api/${ROOM}/health`, method: 'GET', headers: { Origin: 'http://localhost:5500' } }, (res) => {
        res.resume(); res.on('end', () => resolve(res.headers['access-control-allow-origin'] || null));
      });
      req.on('error', reject); req.end();
    });
    assert(corsLocal === 'http://localhost:5500', 'CORS devolve ACAO para origem localhost');

    const corsEvil = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: PORT, path: `/api/${ROOM}/health`, method: 'GET', headers: { Origin: 'https://evil.example' } }, (res) => {
        res.resume(); res.on('end', () => resolve(res.headers['access-control-allow-origin'] || null));
      });
      req.on('error', reject); req.end();
    });
    assert(corsEvil === null, 'CORS NÃO libera origem fora da lista');

    ctl.close();
    console.log('\nSMOKE OK — relay passou em todos os testes');
  } finally {
    server.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
