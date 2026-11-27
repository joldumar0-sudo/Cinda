# MERCEARIA POS — Plataforma SaaS Offline-First (Moçambique)

Sistema comercial completo, **offline-first**, multiempresa e multi-dispositivo para mercearias em Moçambique, construído com **React 19 + TypeScript + Vite PWA + IndexedDB (Dexie.js) + Express + Supabase PostgreSQL**.

---

## 1. Arquitectura e Funcionalidades Principais

- **Operação Offline-First:** Todas as vendas (POS), pagamentos (Dinheiro, M-Pesa, e-Mola, Cartão, Misto e Fiado), caixa diário, movimentos de stock, compras, despesas, clientes e relatórios locais funcionam 100% sem internet usando **IndexedDB / Dexie.js**.
- **Multiempresa & Identidade Visual:** Suporte a múltiplas empresas locais e na nuvem (`MERC_0001`, `MERC_0002`, ...) com isolamento total de dados, logotipo personalizado, paleta de cores, tema claro/escuro e formatos de impressão (**58mm**, **80mm** térmico e **A4**).
- **Sincronização Incremental Multi-Dispositivo:**
  - **Política A:** Transacções append-only (`sales`, `payments`, `cashMovements`, `expenses`, etc.) nunca são sobrescritas e usam chaves de idempotência.
  - **Política B:** Stock sincronizado por deltas (`stockMovements`), evitando perda de vendas simultâneas.
  - **Política C:** Cadastros mestres (`products`, `customers`, `suppliers`, etc.) resolvidos por *Last-Write-Wins* com registo de conflitos (`SYNC_CONFLITO`).
  - **Política D:** Saldo de dívida de clientes recalculado dinamicamente a partir de `creditTransactions`.
- **Backups Avançados:**
  - Agenda automática: **incremental (5 min)**, **diário (21:00)**, **semanal**, **fecho de caixa** e **pré-actualização / pré-restauro**.
  - Exportação e restauro em **ZIP** (com `manifest.json` e `checksum.sha256`) ou **JSON**, com encriptação opcional **AES-256-GCM + PBKDF2-SHA256**.
  - Envio opcional de alertas por email e sincronização de backups para a nuvem.
- **Consola do Desenvolvedor (Super Admin), Licenciamento & Actualizações:**
  - Protegida por código de administrador (`ADMIN_PASSCODE` ou *first-run claim*) + **2FA TOTP** (`otpauth`).
  - Planos comerciais (`BASIC`, `PRO`, `BUSINESS`) com **período de tolerância offline** sem bloquear vendas locais.
  - Canais de actualização (`STABLE`, `PILOT`, `BETA`, `PINNED`), *Feature Flags* por empresa e sessões de suporte técnico com **autorização explícita por PIN da Proprietária**.

---

## 2. Configuração do Backend Supabase

1. Crie um projecto no [Supabase](https://supabase.com).
2. Abra o **SQL Editor** no painel do Supabase e execute integralmente o ficheiro:
   - `supabase/migrations/001_mercearia_multi_tenant.sql`
   Este script cria todas as tabelas multiempresa, índices, restrições de idempotência e políticas **Row-Level Security (RLS)**.
3. Configure as variáveis de ambiente no servidor (ou no painel **Secrets** do AI Studio):
   - `SUPABASE_URL` — URL do seu projecto Supabase
   - `SUPABASE_ANON_KEY` — Chave pública `anon`
   - `SUPABASE_SERVICE_ROLE_KEY` — Chave privada `service_role` (usada exclusivamente no servidor Express `/api/*`)
   - `ADMIN_PASSCODE` — Código mestre opcional para a Consola do Desenvolvedor (mín. 8 caracteres)
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `BACKUP_ALERT_FROM` — opcionais para alertas de backup por email.

> **Nota:** Se as variáveis do Supabase ainda não estiverem configuradas, o servidor arranca normalmente em modo de pré-visualização e todas as funções POS continuam operacionais offline em IndexedDB.

---

## 3. Comandos Disponíveis

```bash
npm install
npm run dev      # Inicia o servidor Express + Vite na porta 3000
npm run build    # Compila o frontend PWA para produção (dist/)
npm start        # Inicia o servidor Express em produção (node server.ts)
npm run lint     # Verificação TypeScript (tsc --noEmit)
npm test         # Executa toda a suite de testes Vitest
```
