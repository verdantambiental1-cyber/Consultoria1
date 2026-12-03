# Publicação autónoma no Cloudflare

O VERDANT CONTROL deixou de depender do Replit no runtime. O mesmo Cloudflare Worker entrega o frontend React/Vite e responde à API em `/api/*`. A base de dados inicial é Cloudflare D1. O Clerk continua responsável pelo login e o Resend será usado para e-mails numa etapa posterior.

O deploy de produção é executado a partir da branch `deploy/cloudflare` através de `npx wrangler deploy`.

## Arquitetura atual

O Worker está definido em `artifacts/verdant/src/worker.ts` e `artifacts/verdant/src/api.ts`. A API valida a sessão do Clerk através do `CLERK_SECRET_KEY`, consulta o e-mail verificado no Clerk e cria o utilizador inicial como administrador quando o e-mail corresponde a `ADMIN_BOOTSTRAP_EMAIL`.

A migração inicial inclui o núcleo necessário para entrar na área autenticada: health check, `/api/control/me`, criação de empresa, listagem e criação de registos, overview e histórico de atividade. A base D1 começa vazia porque este projeto ainda não tem dados para migrar.

Documentos, processamento de IA e alertas/e-mails estão deliberadamente em standby. Essas rotas não encaminham pedidos para o Replit; devolvem uma resposta explícita de preparação para R2/Resend. A chave da OpenAI não é necessária nesta fase.

## Configuração manual no Cloudflare

Na raiz do repositório, crie uma base D1 chamada `verdant-control` e copie o identificador devolvido para `wrangler.jsonc`, substituindo `SUBSTITUIR_COM_ID_D1`:

```bash
npx wrangler d1 create verdant-control
```

Aplique o schema inicial à base remota:

```bash
npx wrangler d1 migrations apply verdant-control --remote
```

No Worker, crie os Secrets seguintes. O valor de `CLERK_SECRET_KEY` é a **Secret Key** do Clerk, não a Publishable Key que já foi usada no frontend:

```bash
npx wrangler secret put CLERK_SECRET_KEY
npx wrangler secret put RESEND_API_KEY
```

`RESEND_API_KEY` pode ser criado agora porque o envio está em standby; a integração será ligada na próxima etapa. A variável pública `ADMIN_BOOTSTRAP_EMAIL` já está no `wrangler.jsonc` com `lucas.secco2@greif.com`. A palavra-passe não é guardada no código nem no GitHub: o Clerk gere a credencial do utilizador.

No Clerk Dashboard, mantenha o domínio `verdant-ambiental.verdant-ambiental1.workers.dev` autorizado. A Publishable Key continua configurada como variável de build do frontend no Cloudflare.

## Publicação

Depois de substituir o ID da D1 e criar os Secrets:

```bash
pnpm install --frozen-lockfile
pnpm --filter @workspace/verdant run build
npx wrangler deploy
```

Testes rápidos após a publicação:

```bash
curl -i https://verdant-ambiental.verdant-ambiental1.workers.dev/api/healthz
```

Sem sessão, `/api/control/me` deve responder `401`. Depois do login Clerk, deve responder com o e-mail e a lista de empresas. Como a D1 começa vazia, o primeiro passo na área autenticada será criar a empresa.

## Próxima etapa

Depois de confirmar que o login e a área base funcionam, serão ligados R2 para documentos, Resend para envio real e Cron/Queues para processamento de alertas. A inteligência documental continuará desligada até ser escolhida uma solução de processamento compatível com os limites gratuitos.
