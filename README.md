# ZUIL MODS — Sistema Oficial de Acesso

Sistema completo e gratuito de geração, validação e gerenciamento de KEYs usando **HTML/CSS/JS** no frontend, **Cloudflare Workers** no backend e **Cloudflare D1** como banco de dados.

---

## Estrutura do Projeto

```
zuil-mods/
├── public/
│   ├── index.html      # Página principal (gerar KEY)
│   ├── admin.html      # Painel administrativo protegido
│   ├── style.css       # Tema escuro neon (roxo/azul/ciano)
│   └── script.js       # Lógica do gerador, cópia e contador
├── src/
│   └── worker.js       # Backend API + Static Assets
├── schema.sql          # Tabelas e índices do D1
├── wrangler.toml       # Configuração do Cloudflare Workers
├── package.json        # Scripts úteis
└── README.md           # Este tutorial
```

---

## Como Publicar Gratuitamente na Cloudflare (Passo a Passo)

### 1. Pré-requisitos
- Node.js instalado (v18 ou superior)
- Conta gratuita na [Cloudflare](https://dash.cloudflare.com/sign-up)

### 2. Instalar dependências e fazer login
No terminal, dentro da pasta `zuil-mods`:
```bash
npm install
npx wrangler login
```

### 3. Criar o banco de dados D1
```bash
npx wrangler d1 create zuil-mods-db
```
Copie o `database_id` exibido no terminal e cole em `wrangler.toml`, substituindo `COLE_SEU_DATABASE_ID_AQUI`.

### 4. Criar as tabelas no banco D1
```bash
# Produção (remoto)
npm run db:init:remote

# Local (para testes)
npm run db:init:local
```

### 5. Configurar as senhas secretas do Painel Admin
Nunca coloque senhas no código! Use os Secrets da Cloudflare:
```bash
npx wrangler secret put ADMIN_USER
# Digite o usuário desejado (ex: admin)

npx wrangler secret put ADMIN_PASSWORD
# Digite uma senha forte
```

### 6. Publicar o projeto
```bash
npm run deploy
```
Pronto! A Cloudflare exibirá a URL gratuita do seu site (ex: `https://zuil-mods.seu-subdominio.workers.dev`).

---

## Como Acessar e Testar

- **Página Principal:** `https://SEU-DOMINIO.workers.dev/`
- **Painel Administrativo:** `https://SEU-DOMINIO.workers.dev/admin.html`
- **Health Check:** `GET /api/health`

### Testando a validação de KEY via API
```bash
curl -X POST https://SEU-DOMINIO.workers.dev/api/key/validate   -H "Content-Type: application/json"   -d '{"key":"ZUIL-XXXX-XXXX-XXXX-XXXX","device_id":"meu-celular-123"}'
```
- Na primeira chamada, a KEY é vinculada automaticamente ao `device_id`.
- Se outro `device_id` tentar usar a mesma KEY, o servidor bloqueia com `device_mismatch`.
