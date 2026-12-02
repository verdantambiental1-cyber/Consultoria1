---
name: Plano gradual para Cloudflare
description: Destino de hospedagem e sequência de migração do VERDANT CONTROL.
---

Os PDFs fazem parte do VERDANT CONTROL, não de um produto separado. O site completo será hospedado na Cloudflare futuramente. Na etapa atual, continuar usando as APIs, banco e worker existentes; não duplicar endpoints nem substituir a arquitetura. O usuário quer adiar a criação e aplicação do banco Cloudflare.

**Why:** o usuário pediu o destino Cloudflare para o futuro, mas especificou que esta etapa deve concluir a implementação existente sem duplicar APIs ou trocar a arquitetura.

**How to apply:** manter a gestão documental dentro do VERDANT CONTROL e reutilizar Express/PostgreSQL, APIs, fila e worker atuais. Não migrar partes para Pages/Functions/R2/D1 nem provisionar banco Cloudflare até nova solicitação explícita.
