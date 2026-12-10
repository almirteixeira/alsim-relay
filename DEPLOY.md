# Deploy do alsim-relay — cPanel e hospedagem em geral

O relay é um app **Node.js** (não é site estático). O AlSim e as páginas de
controle continuam sites estáticos — só o relay precisa de um lugar que rode Node.

---

## 1. Pré-requisito: o seu cPanel tem Node.js?

No cPanel, procure **"Setup Node.js App"** / **"Aplicativos Node.js"** /
**Application Manager** (em "Software" ou "Desenvolvimento").

| Tem Node.js App? | Caminho |
|---|---|
| **Sim** | Siga a §2 abaixo |
| **Não** (hosting compartilhado só PHP/estático) | Suba o relay em outro lugar que rode Node — [Render](https://render.com), [Railway](https://railway.app), [Fly.io](https://fly.io) ou um VPS — e use a mesma configuração de `.env` da §4. O AlSim continua no cPanel normalmente |

---

## 2. Criar o app no cPanel (Node.js App)

1. **Setup Node.js App → Create Application**
   - **Node version:** a mais recente disponível (≥ 18)
   - **Application root:** `alsim-relay` (ex.: `/home/SEUUSER/alsim-relay`)
   - **Application URL:** escolha domínio/subdomínio, ex.
     `https://relay.seusite.com.br` — **esse é o endereço que você vai colocar
     na aba Plugins do AlSim**
   - **Startup file:** `src/server.js`
2. Salve. O cPanel cria a árvore e define a variável `PORT` sozinho (não
   sobrescreva).

---

## 3. Subir os arquivos

**Opção A — File Manager (mais fácil):**

1. No repo local, zip: `package.json`, `package-lock.json`, `src/`, `.env` (ver §4)
   — **sem** `node_modules/`, sem `.git`.
2. File Manager → pasta do app → **Upload** → extrair.

**Opção B — Terminal do cPanel:**

```bash
cd ~/alsim-relay
# se o repo estiver no GitHub:
git clone https://github.com/almirteixeira/alsim-relay.git tmp
mv tmp/* tmp/.[!.]* . 2>/dev/null; rmdir tmp
```

**Instalar dependência (obrigatório):** no Terminal do cPanel:

```bash
cd ~/alsim-relay
npm install --production
```

(Ou no Node.js App, botão **Run NPM Install**.)

---

## 4. Configurar com `.env`

Crie `~/alsim-relay/.env` (o `.env.example` é o modelo):

```ini
# cPanel: NÃO defina PORT — a plataforma injeta a porta do proxy
HOST=127.0.0.1

# Origens do navegador liberadas (CORS + WebSocket), separadas por vírgula.
# Liste o site do AlSim e as páginas de controle:
ALLOW_ORIGINS=https://alsim.seusite.com.br,https://controle.seusite.com.br
```

Notas:

- **`HOST=127.0.0.1` é o correto no cPanel** — o proxy do cPanel fala com o Node
  localmente; não use `0.0.0.0` lá.
- **`ALLOW_ORIGINS=*`** libera qualquer site (só para teste rápido — evite em produção).
- `localhost`/`127.0.0.1` sempre passam, mesmo sem estar na lista (útil para testar
  a demo local contra o relay hospedado? não — a demo local usa o relay local.
  A lista é para o navegador remoto).

Depois de mexer no `.env`, **reinicie o app** no Node.js App (botão Restart).

---

## 5. Rodar e verificar

1. No Node.js App: **Start/Restart**. O log deve mostrar
   `alsim-relay em http://127.0.0.1:<porta> (WS + REST)`.
2. Teste REST de fora (substitua a URL do app):

```bash
curl https://relay.seusite.com.br/api/qualquer-sala/health
# → {"room":"qualquer-sala","simConnected":false,...}
```

3. No navegador, abra o AlSim hospedado → **Configurações → 🧩 Plugins** →
   habilitar **AlSim Relay** → URL do relay = `https://relay.seusite.com.br` →
   sala (vazio gera uma) → **Salvar**.
4. Badge verde `API · sala … · conectado` = WS conectou.

---

## 6. AlSim e páginas de controle (estáticos, no mesmo cPanel)

Não mudam nada: suba a pasta `alsim/` como site estático (Document Root de um
domínio/addon/subdomínio, ou `public_html/alsim/`). O plugin já vem dentro
(`assets/plugins/relay-bridge/`), então os scripts do bridge sobem junto.

A página de controle (`alsim-bridge/demo/` ou a sua) é outro site estático —
mesma hospedagem ou outra. Lá, `?room=` precisa ser a **mesma sala** configurada
no AlSim.

---

## 7. Se o WebSocket não conectar (troubleshooting)

| Sintoma | Causa provável | Solução |
|---|---|---|
| Badge fica `offline — relay rodando?` | App parado / URL errada | Conferir Start no Node.js App e a URL exata (sem `/` no final) |
| WS falha mas `curl /health` OK | Proxy do cPanel sem upgrade WebSocket | Ver `error_log` do app; em alguns hosts é preciso habilitar WebSocket no proxy (ou Cloudflare: rede → WebSockets → On) |
| `403` no WS / CORS bloqueado no fetch | Origem fora de `ALLOW_ORIGINS` | Acrescentar a origem exata (com `https://`) no `.env` e reiniciar |
| Mistura de conteúdo (page `https://` → `ws://`) | Relay exposto só em HTTP | Usar o endereço `https://` do cPanel — o bridge converte para `wss://` sozinho |

---

## 8. Segurança (produção)

- A **sala é o token**: quem tem o id controla o simulador. Gere salas longas/
  não publique a URL da sala em lugar público.
- Mantenha `ALLOW_ORIGINS` enxuto (só os seus sites).
- Relay em `127.0.0.1` atrás do proxy do cPanel = bom padrão.
- Se um dia precisar de mais camada (token por mensagem, TLS próprio), o plano
  `PLANO-bridge-api-client-side.md` §7 já aponta o caminho.
