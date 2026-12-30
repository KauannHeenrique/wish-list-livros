'use strict';
// Teste de fumaça: sobe o servidor numa porta temporária com banco descartável
// e exercita cadastro, login, livros, abas (posse/leitura), avaliação e
// isolamento entre duas contas.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3457;
const BASE = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'livros-test-'));

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const r = await fetch(BASE + url, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const setCookie = r.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
}
const assert = (cond, msg) => { if (!cond) throw new Error('FALHOU: ' + msg); console.log('ok -', msg); };

async function main() {
  const server = spawn('node', ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATABASE_PATH: path.join(tmp, 'test.db') },
    stdio: 'pipe',
  });
  try {
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(BASE + '/api/health')).ok) break; } catch { /* aguardando */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    const ana = client();
    const beto = client();

    let r = await ana('POST', '/api/register', { name: 'Ana', email: 'ana@exemplo.com', password: 'senha-forte-1' });
    assert(r.status === 201, 'cadastro da Ana');
    r = await ana('POST', '/api/register', { name: 'Ana', email: 'ana@exemplo.com', password: 'senha-forte-1' });
    assert(r.status === 409, 'e-mail duplicado é recusado');

    r = await ana('POST', '/api/books', { title: 'Rangers 1 — Ruínas de Gorlan', authors: 'John Flanagan', price_cents: 4990, possession: 'want' });
    assert(r.status === 201, 'Ana adiciona livro a comprar');
    const bookId = r.data.book.id;
    r = await ana('POST', '/api/books', { title: 'Rangers 1 — Ruínas de Gorlan', authors: 'John Flanagan' });
    assert(r.status === 409, 'livro duplicado é recusado');

    r = await ana('PATCH', `/api/books/${bookId}`, { possession: 'owned' });
    assert(r.data.book.possession === 'owned', 'marcar Comprei move para Tenho');
    r = await ana('PATCH', `/api/books/${bookId}`, { reading: 'read', rating: 5, review: 'Adorei!' });
    assert(r.data.book.reading === 'read' && r.data.book.rating === 5, 'marcar lido e avaliar');

    r = await ana('POST', '/api/books', { title: 'Livro Emprestado', authors: 'Alguém', possession: 'none', reading: 'read', rating: null });
    assert(r.status === 201, 'adicionar lido sem ter o livro');

    r = await beto('POST', '/api/register', { name: 'Beto', email: 'beto@exemplo.com', password: 'senha-forte-2' });
    assert(r.status === 201, 'cadastro do Beto');
    r = await beto('GET', '/api/books');
    assert(r.data.books.length === 0, 'isolamento: Beto não vê os livros da Ana');
    r = await beto('PATCH', `/api/books/${bookId}`, { possession: 'want' });
    assert(r.status === 404, 'isolamento: Beto não altera livro da Ana');
    r = await beto('DELETE', `/api/books/${bookId}`);
    assert(r.status === 404, 'isolamento: Beto não remove livro da Ana');

    const anon = client();
    r = await anon('GET', '/api/books');
    assert(r.status === 401, 'sem login não acessa a lista');
    r = await anon('POST', '/api/login', { email: 'ana@exemplo.com', password: 'errada-123' });
    assert(r.status === 401, 'senha errada é recusada');
    r = await anon('POST', '/api/login', { email: 'ana@exemplo.com', password: 'senha-forte-1' });
    assert(r.status === 200, 'login da Ana');
    r = await anon('GET', '/api/books');
    assert(r.data.books.length === 2, 'Ana vê os 2 livros dela após login');

    // prioridade + página atual (ordenação/detalhe do app)
    r = await ana('POST', '/api/books', { title: 'Livro Prioritário', authors: 'Alguém', priority: 'high', pages: 320, year: 2020 });
    assert(r.status === 201 && r.data.book.priority === 'high' && r.data.book.pages === 320, 'adicionar com prioridade/páginas/ano');
    r = await ana('PATCH', `/api/books/${r.data.book.id}`, { current_page: 42 });
    assert(r.data.book.current_page === 42, 'página atual salva');

    // importação do arquivo real (43 livros) e contadores sobrepostos 31/12/9
    const importPath = path.join(__dirname, '..', '..', 'your_files', 'meus-livros-importar.json');
    if (fs.existsSync(importPath)) {
      const payload = JSON.parse(fs.readFileSync(importPath, 'utf8'));
      const imp = client();
      await imp('POST', '/api/register', { name: 'Importador', email: 'imp@exemplo.com', password: 'senha-forte-3' });
      r = await imp('POST', '/api/books/import', payload);
      assert(r.data.imported === 43 && r.data.skipped === 0, 'importa os 43 livros');
      r = await imp('POST', '/api/books/import', payload);
      assert(r.data.imported === 0 && r.data.skipped === 43, 'reimportar não duplica');
      r = await imp('GET', '/api/books');
      const bs = r.data.books;
      assert(bs.filter((b) => b.possession === 'want').length === 31, 'contador A comprar = 31');
      assert(bs.filter((b) => b.possession === 'owned').length === 12, 'contador Tenho = 12 (sobreposto)');
      assert(bs.filter((b) => b.reading === 'read').length === 9, 'contador Lidos = 9 (sobreposto)');
    }

    r = await ana('DELETE', `/api/books/${bookId}`);
    assert(r.status === 200, 'remover livro');
    console.log('\nTodos os testes passaram.');
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
