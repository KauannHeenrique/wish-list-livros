# Wish List de Livros

Site independente (sem Muse) para organizar seus livros: **A comprar**,
**Tenho**, **Lidos** e **Sugestões**. Cada pessoa cria a própria conta com
e-mail e senha e tem a lista isolada das outras.

- Posse (a comprar / tenho / não tenho) e leitura (não li / lendo / lido)
  são independentes: dá para ter lido um livro que você não tem, e o
  contador de "tenho" é separado do de "lidos".
- Clicar num livro abre a ficha com capa, sinopse, avaliação (estrelas +
  resenha), remover e comparador de preços.
- Busca de livros só em português (Google Books, com Open Library de reserva).
- Visual idêntico ao app do Muse: tema verde-escuro `#1d4d3b` sobre
  `#eef2ef`, títulos em Lora, hero com total/contadores por aba, 4 abas com
  ícones e badges, cards em lista vertical, modo claro/escuro.
- **Importar**: botão no topo (logado) aceita um arquivo JSON exportado
  (`{ "books": [...] }`) e insere os livros na sua conta sem duplicar
  (título+autor), preservando posse, leitura, nota, resenha, preço,
  sinopse e link.
- Sugestões só aparecem ao clicar em **Gerar recomendações**, desconsiderando
  livros que você já tem ou que já estão na lista. Com `OPENAI_API_KEY`,
  usa IA; sem ela, sugere por autor/assunto.
- Importar por link de loja, adicionar manualmente, prioridade e
  ordenação (Prioridade/Mais recentes/Menor preço/Título); capas e sinopses
  que faltam são buscadas automaticamente ao importar/adicionar.
- Comparador: Amazon, Livrarias Curitiba, Mercado Livre, Magazine Luiza,
  Estante Virtual e Americanas, com link de cada loja e selo de "mais em
  conta" quando há preço real (Livrarias Curitiba e Martins Fontes retornam preço via
  API pública dela; as demais bloqueiam leitura automática, então entram só
  com link de busca — nenhum preço é inventado).

## Stack

- **Node.js ≥ 22.5** + **Express** (única dependência).
- **SQLite** embutido no Node (`node:sqlite`), sem servidor de banco.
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

O banco é criado vazio em `data/livros.db` na primeira execução.
Teste rápido (cadastro, login, abas, avaliação, isolamento entre contas):

```bash
npm test
```

## Variáveis de ambiente

Veja `.env.example`. Resumo:

| Variável | Para quê |
|---|---|
| `PORT` | Porta do servidor (padrão 3000; hospedagens injetam a delas) |
| `DATABASE_PATH` | Caminho do arquivo SQLite (padrão `./data/livros.db`) |
| `COOKIE_SECURE` | `1` em produção com HTTPS (cookie só via conexão segura) |
| `OPENAI_API_KEY` | Opcional: recomendações via IA |
| `OPENAI_MODEL` | Opcional: modelo da OpenAI (padrão `gpt-4o-mini`) |
| `GOOGLE_BOOKS_API_KEY` | Opcional: aumenta a cota da busca de livros |

> Sem `GOOGLE_BOOKS_API_KEY`, a busca usa a cota pública compartilhada do
> Google Books, que pode estourar; nesse caso o site cai automaticamente
> para o Open Library (capas sim, sinopse nem sempre). Criar a chave é
> grátis no Google Cloud Console (API "Books API").

## Deploy

### Render / Railway (mais fácil)

1. Suba o projeto no GitHub (abaixo).
2. Crie um **Web Service** apontando para o repositório.
   - Build: `npm install`
   - Start: `npm start`
   - Node ≥ 22.5 (defina `NODE_VERSION=22` se precisar).
3. **Importante — disco persistente:** o SQLite é um arquivo. Sem volume
   persistente, contas e livros somem a cada deploy/reinício. No Render,
   adicione um *Persistent Disk* (ex.: montado em `/data`) e defina
   `DATABASE_PATH=/data/livros.db`. No Railway, adicione um *Volume* e faça
   o mesmo. (Planos gratuitos geralmente não têm disco persistente.)
4. Defina `COOKIE_SECURE=1` e, se quiser, as chaves opcionais.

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
git commit -m "Wish List de Livros: versão standalone com contas próprias"
git branch -M main
git remote add origin https://github.com/SEU-USUARIO/wish-list-de-livros.git
git push -u origin main
```

O `.gitignore` já exclui `node_modules/`, `.env` e o banco (`data/`, `*.db`),
então nenhuma conta, senha ou lista pessoal vai para o repositório.

## Estrutura

```
src/server.js      API + autenticação + banco (SQLite)
public/            frontend (index.html, style.css, app.js)
test/smoke.js      teste de fumaça (npm test)
.env.example       variáveis de ambiente
```
