# Publicação no Cloudflare

Este documento descreve como o VERDANT CONTROL é publicado no Cloudflare e onde
ficam os dados sensíveis.

## Arquitetura

O site é publicado como um **Cloudflare Worker** que:

1. entrega o frontend compilado (React + Vite) a partir da pasta
   `artifacts/verdant/dist/public`;
2. encaminha todos os pedidos `/api/*` para o servidor Express existente,
   definido na variável `API_ORIGIN`.

O encaminhamento mantém o browser numa única origem, por isso as cookies de
sessão do Clerk continuam a ser *first-party* e o proxy do Clerk
(`/api/__clerk`) continua a funcionar — o Worker envia `X-Forwarded-Host` com o
domínio público.

O servidor Express **continua a correr num host Node** (hoje o Replit). Ele não
pode ser executado diretamente num Worker porque depende de módulos exclusivos
de Node: `pdfkit`, `@napi-rs/canvas`, `@google-cloud/storage`,
`@replit/connectors-sdk`, `http-proxy-middleware` e `pino`.

## Ficheiros relevantes

| Ficheiro | Função |
| --- | --- |
| `artifacts/verdant/src/worker.ts` | Worker: serve a SPA e encaminha `/api` |
| `artifacts/verdant/wrangler.jsonc` | Configuração do Worker, assets e `API_ORIGIN` |
| `artifacts/verdant/vite.config.ts` | Build sem exigir `PORT`/`BASE_PATH` |
| `pnpm-workspace.yaml` | Permite o build do `esbuild` em CI |

## Passos de publicação

### 1. Servidor Node acessível

Publique o servidor API (Replit → *Deploy*, ou outro host Node) e copie a URL
pública, por exemplo `https://verdant-control.replit.app`.

No host Node devem existir os Secrets já usados pela aplicação:

- `DATABASE_URL`
- `CLERK_SECRET_KEY`
- `CLERK_PUBLISHABLE_KEY`
- `ADMIN_BOOTSTRAP_EMAIL` (já definido em `.replit`)
- `ADMIN_BOOTSTRAP_PASSWORD`
- `PRIVATE_OBJECT_DIR`, `AI_INTEGRATIONS_OPENAI_API_KEY` (se usar documentos e IA)

### 2. Configurar o Worker

Edite `artifacts/verdant/wrangler.jsonc` e substitua `API_ORIGIN` pela URL do
servidor Node:

```jsonc
"vars": { "API_ORIGIN": "https://SEU-DOMINIO.replit.app" }
```

### 3. Compilar e publicar

```bash
pnpm install --frozen-lockfile
pnpm --filter @workspace/verdant run build
cd artifacts/verdant
npx wrangler login
npx wrangler deploy
```

O `wrangler` lê o `wrangler.jsonc` dessa pasta e publica o site.

### 4. Domínio próprio (opcional)

No painel do Cloudflare: **Workers & Pages → verdant-control → Settings →
Domains & Routes → Add custom domain**.

### 5. Clerk

No Clerk Dashboard, adicione o domínio publicado (Cloudflare ou domínio
próprio) às origens permitidas da instância, para que o login seja aceite nesse
domínio.

## Onde fica a palavra-passe

A autorização do utilizador inicial é feita por
`artifacts/api-server/src/control/bootstrap.ts`, que corre **no servidor
Express no arranque** e lê:

- `ADMIN_BOOTSTRAP_EMAIL` — já configurado como `lucas.secco2@greif.com` em `.replit`;
- `ADMIN_BOOTSTRAP_PASSWORD`.

Como o servidor Express continua num host Node, **a palavra-passe tem de ser
configurada nos Secrets desse host** (por exemplo, Replit → *Secrets*), com o
nome `ADMIN_BOOTSTRAP_PASSWORD`. O Cloudflare apenas publica o site e encaminha
os pedidos, por isso não precisa dessa palavra-passe.

A palavra-passe nunca deve ser escrita no código, no `.replit` nem em qualquer
ficheiro versionado no GitHub.

Se mais tarde a API for migrada para o Cloudflare (Cloudflare Containers ou uma
reescrita para Workers), o Secret passa a ser criado assim:

```bash
npx wrangler secret put ADMIN_BOOTSTRAP_PASSWORD
```

## Verificação após publicar

- `https://SEU-DOMINIO/` — site público;
- `https://SEU-DOMINIO/controle` — redireciona para o login se não houver sessão;
- `https://SEU-DOMINIO/api/control/me` — devolve `401` sem sessão, o que prova
  que o encaminhamento para a API está a funcionar;
- depois de entrar com a conta autorizada, a área `/controle` deve abrir com
  privilégios de administrador.

## Limitações conhecidas

- O Worker não executa o servidor Express; a API tem de estar publicada e
  acessível por HTTPS.
- A publicação completa da API no Cloudflare exige reescrever a geração de PDF,
  o armazenamento de ficheiros, o envio de e-mail e o worker de alertas, ou
  correr o servidor atual em Cloudflare Containers (plano pago).
