# Meu Acervo Virtual

Site independente (sem Muse) para organizar seus livros: **A comprar**,
**Tenho**, **Lidos**, **Sugestões** e **Comunidade**. Cada pessoa cria a própria conta com
e-mail e senha e tem a lista isolada das outras.

- Posse (a comprar / tenho / não tenho) e leitura (não li / lendo / lido)
  são independentes: dá para ter lido um livro que você não tem, e o
  contador de "tenho" é separado do de "lidos".
- Clicar num livro abre a ficha com capa, sinopse, avaliação (estrelas +
  resenha), remover e comparador de preços.
- Busca de livros ao vivo (sem botão: resultados conforme digita, a
  partir de 2 caracteres, com debounce e cache; apagar o texto limpa os
  resultados) e só em português: catálogos da Livrarias Curitiba e da
  Martins Fontes filtrando Idioma=Português (edição brasileira, com capa e
  preço); Google Books/Open Library só de reserva, com filtro estrito de
  idioma para não aparecer título em inglês.
- Visual idêntico ao app do Muse: tema verde-escuro `#1d4d3b` sobre
  `#eef2ef`, títulos em Lora, hero com total/contadores por aba, 4 abas com
  ícones e badges, cards em lista vertical, modo claro/escuro.
- **Menu da conta**: tocar no avatar/nome no topo abre um menu com foto de
  perfil, importar, privacidade, tema claro/escuro e sair. A foto é
  redimensionada no aparelho (~256px JPEG) e guardada no banco, então
  aparece no topo e na Comunidade (busca, pedidos, amigos, feed e
  estante) sem sumir em deploy; sem foto, vale a inicial do nome.
- **Importar**: no menu da conta, aceita um arquivo JSON exportado
  (`{ "books": [...] }`) e insere os livros na sua conta sem duplicar
  (título+autor), preservando posse, leitura, nota, resenha, preço,
  sinopse e link.
- Sugestões só aparecem ao clicar em **Gerar recomendações**, desconsiderando
  livros que você já tem ou que já estão na lista. Com `OPENAI_API_KEY`,
  usa IA; sem ela, sugere por autor/assunto.
- Importar por link de loja, adicionar manualmente, prioridade e
  ordenação (Prioridade/Mais recentes/Menor preço/Título); capas e sinopses
  que faltam são buscadas automaticamente ao importar/adicionar, sempre
  conferindo título + autor (kit/box e volume diferente não entram; sem
  correspondência confirmada fica a capa tipográfica). No menu da conta,
  **Corrigir capas** recheca todas as capas já salvas e troca/remove as
  que não correspondem ao livro.
- **Comunidade**: adicione amigos pelo nome ou e-mail (a outra pessoa
  precisa aceitar) e veja a estante um do outro **somente leitura** —
  desejos, livros que tem, lendo agora, lidos com notas e resenhas —
  ótimo para não repetir presente. Cada um escolhe na aba Privacidade o
  que os amigos veem (desejos/tenho/lendo/lidos), e o feed de Atividade
  mostra o que os amigos começaram/terminaram de ler, avaliaram e
  colocaram na lista de desejos. Ninguém mexe nos livros de ninguém: o
  servidor só aceita escrita nos dados do próprio usuário logado.
- Comparador: Amazon, Livrarias Curitiba, Mercado Livre, Magazine Luiza,
  Estante Virtual e Americanas, com link de cada loja e selo de "mais em
  conta" quando há preço real (Livrarias Curitiba e Martins Fontes retornam preço via
  API pública dela; as demais bloqueiam leitura automática, então entram só
  com link de busca — nenhum preço é inventado).

## Stack

- **Node.js ≥ 22.5** + **Express** e **pg** (driver do Postgres).
- **Banco:** com `DATABASE_URL`, usa **Postgres externo** (ex.: Neon
  grátis) — é o modo de produção, para contas e livros não sumirem a cada
  deploy. Sem `DATABASE_URL`, usa **SQLite** embutido no Node
  (`node:sqlite`), para rodar local e nos testes.
- Senhas com **scrypt** (hash forte com salt) e sessão em cookie
  `httpOnly` (o banco guarda só o hash do token).
- Frontend em HTML/CSS/JS puro, servido pelo próprio servidor, responsivo.

Escolhida por ser simples de hospedar: um processo só, um arquivo de banco.

## Rodar local

```bash
npm install
cp .env.example .env   # opcional; ajuste se quiser
npm start              # http://localhost:3000
```

Sem `DATABASE_URL`, o banco SQLite é criado vazio em `data/livros.db` na
primeira execução. Com `DATABASE_URL`, as tabelas são criadas
automaticamente no Postgres na inicialização.
Teste rápido (cadastro, login, abas, avaliação, isolamento entre contas):

```bash
npm test
```

## Variáveis de ambiente

Veja `.env.example`. Resumo:

| Variável | Para quê |
|---|---|
| `PORT` | Porta do servidor (padrão 3000; hospedagens injetam a delas) |
| `DATABASE_URL` | Connection string do Postgres externo (produção; ver Neon abaixo). Sem ela, usa SQLite local |
| `DATABASE_PATH` | Caminho do arquivo SQLite local (padrão `./data/livros.db`) |
| `COOKIE_SECURE` | `1` em produção com HTTPS (cookie só via conexão segura) |
| `OPENAI_API_KEY` | Opcional: recomendações via IA |
| `OPENAI_MODEL` | Opcional: modelo da OpenAI (padrão `gpt-4o-mini`) |
| `GOOGLE_BOOKS_API_KEY` | Opcional: aumenta a cota da reserva de busca de livros |

> A busca principal usa os catálogos das livrarias brasileiras e não
> depende de chave. O Google Books é só reserva (sem chave, a cota pública
> compartilhada pode estourar) e o Open Library é a última reserva, sempre
> com filtro estrito de português. Criar a chave é grátis no Google Cloud
> Console (API "Books API").

## Deploy

### Render / Railway (mais fácil)

1. Suba o projeto no GitHub (abaixo).
2. Crie um **Web Service** apontando para o repositório.
   - Build: `npm install`
   - Start: `npm start`
   - Node ≥ 22.5 (defina `NODE_VERSION=22` se precisar).
3. **Importante — banco que não reseta:** no plano grátis do Render o
   disco é temporário: sem banco externo, contas e livros somem a cada
   deploy/reinício. Configure o Postgres grátis do Neon (passo a passo
   abaixo) e defina `DATABASE_URL` no Render. Com isso os dados ficam
   fora do servidor web e sobrevivem a deploys.
4. Defina `COOKIE_SECURE=1` e, se quiser, as chaves opcionais.

### Banco grátis no Neon (não reseta)

1. Crie uma conta grátis em [neon.tech](https://neon.tech) (dá para entrar
   com o GitHub).
2. Crie um projeto novo (qualquer nome, ex.: `meu-acervo-virtual`; região
   mais perto, ex.: AWS São Paulo `sa-east-1`, se aparecer).
3. Na página do projeto, copie a **connection string** (começa com
   `postgresql://...` e termina com `?sslmode=require`). É a senha do
   banco: não cole em código nem compartilhe.
4. No Render, abra o serviço do site → **Environment** → **Add
   Environment Variable**: nome `DATABASE_URL`, valor = a connection
   string copiada. Salve.
5. O Render faz redeploy sozinho (ou use **Manual Deploy**). Na subida, o
   site cria as tabelas no Neon automaticamente. Confira em
   `/api/health`: deve responder `{"ok":true,"db":"postgres"}`.
6. Como o banco começa vazio, crie sua conta de novo no site e reimporte
   o JSON dos livros pelo **Importar** no menu da conta. Daí em diante, deploy
   nenhum apaga mais nada.

### VPS (ex.: Ubuntu com Node instalado)

```bash
git clone <seu-repositorio>
cd livros-site
npm install --omit=dev
COOKIE_SECURE=1 PORT=3000 npm start
```

Para manter rodando, use um gerenciador de processos (ex.: `pm2 start
src/server.js --name livros`) e um proxy reverso com HTTPS (Caddy ou Nginx
+ Let's Encrypt) na frente.

## Subir no GitHub

```bash
cd livros-site
git init
git add .
git commit -m "Meu Acervo Virtual: versão standalone com contas próprias"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/wish-list-de-livros.git
git push -u origin main
```

O `.gitignore` já exclui `node_modules/`, `.env` e o banco (`data/`, `*.db`),
então nenhuma conta, senha ou lista pessoal vai para o repositório.

## Estrutura

```
src/server.js      API + autenticação
src/db.js          banco: Postgres via DATABASE_URL ou SQLite local
public/            frontend (index.html, style.css, app.js, config.js = nome do site)
test/smoke.js      teste de fumaça (npm test)
.env.example       variáveis de ambiente
```
