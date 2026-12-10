# alsim-relay

Relay temporário que torna o **AlSim** (client-side, rodando no navegador) acessível
como API para outras páginas web. **Só roteia mensagens por sala (room) — nunca
simula.** Todo o processamento continua na aba do AlSim.

Parte do projeto [AlSim](https://github.com/almirteixeira/projeto-alsim); contrato
completo em `../PLANO-bridge-api-client-side.md`.

## Papel

```
[página de controle] ←WS/REST→ [alsim-relay] ←WS→ [aba AlSim + alsim-bridge]
```

- WebSocket: roteia por `room`, correlaciona por `id`, cacheia o último `state`.
- REST (fachada para `fetch`): `GET /api/:room/state`, `POST /api/:room/inputs`,
  `POST /api/:room/param`, `GET /api/:room/health`.
- Bind padrão: `127.0.0.1` (API temporária local). A `room` id aleatória é o token.

## Rodar

```bash
npm install
npm start        # ws://127.0.0.1:8787
```

Configuração opcional por `.env` (copie de `.env.example`): `PORT`, `HOST`,
`ALLOW_ORIGINS` (origens de navegador liberadas em CORS/WS).

## Subir em produção (cPanel, Render, VPS…)

Ver **[DEPLOY.md](DEPLOY.md)** — guia passo a passo para cPanel (Node.js App),
`.env` de produção e troubleshooting de WebSocket.

## Status

Fase F1 do plano (WS + salas + roteio + cache + REST básico). Ainda em construção.
