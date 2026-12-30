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
    return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) };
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
    const emprestadoId = r.data.book.id;
    assert(r.data.book.possession === 'none' && r.data.book.reading === 'read',
      'lido sem ter: posse none e leitura read coexistem');
    r = await ana('PATCH', `/api/books/${emprestadoId}`, { possession: 'want' });
    assert(r.data.book.possession === 'want' && r.data.book.reading === 'read',
      'lido sem ter entra em A comprar sem perder o Já lido');
    r = await ana('PATCH', `/api/books/${emprestadoId}`, { possession: 'none' });
    assert(r.data.book.possession === 'none' && r.data.book.reading === 'read',
      'corrigir posse para não tenho preserva a leitura');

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


    // ---------- comunidade: amizade, estante somente leitura, privacidade, feed ----------
    const anaId = (await ana('GET', '/api/me')).data.user.id;
    const betoId = (await beto('GET', '/api/me')).data.user.id;

    r = await beto('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.status === 403, 'comunidade: sem amizade não vê a estante');

    r = await ana('GET', '/api/community/search?q=beto');
    assert(r.data.results.length === 1 && r.data.results[0].id === betoId, 'comunidade: busca por nome encontra');
    assert(!('email' in r.data.results[0]) && r.data.results[0].email_masked.includes('***'),
      'comunidade: busca não expõe e-mail completo');
    r = await ana('GET', '/api/community/search?q=beto@exemplo.com');
    assert(r.data.results.length === 1, 'comunidade: busca por e-mail exato encontra');

    r = await ana('POST', '/api/community/friends/request', { user_id: betoId });
    assert(r.status === 201 && r.data.status === 'pending_sent', 'comunidade: pedido de amizade enviado');
    r = await ana('POST', '/api/community/friends/request', { user_id: betoId });
    assert(r.status === 409, 'comunidade: pedido duplicado é recusado');
    r = await beto('GET', '/api/community');
    assert(r.data.pending_received.length === 1, 'comunidade: Beto vê pedido pendente (badge)');
    r = await ana('POST', `/api/community/friends/${betoId}/accept`);
    assert(r.status === 404, 'comunidade: quem pediu não aceita o próprio pedido');
    r = await beto('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.status === 403, 'comunidade: pedido pendente ainda não libera a estante');
    r = await beto('POST', `/api/community/friends/${anaId}/accept`);
    assert(r.status === 200 && r.data.status === 'friends', 'comunidade: Beto aceita a amizade');

    // eventos de feed gerados pelas ações da Ana
    r = await ana('POST', '/api/books', { title: 'Desejo Novo', authors: 'Autora', possession: 'want', price_cents: 3990 });
    assert(r.status === 201, 'comunidade: Ana adiciona desejo (gera evento)');
    const desejoId = r.data.book.id;
    const prio = (await ana('GET', '/api/books')).data.books.find((b) => b.title === 'Livro Prioritário');
    await ana('PATCH', `/api/books/${prio.id}`, { reading: 'reading' });
    await ana('PATCH', `/api/books/${prio.id}`, { reading: 'read', rating: 4, review: 'Muito bom' });

    r = await beto('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.status === 200 && r.data.books.some((b) => b.title === 'Desejo Novo'),
      'comunidade: amigo vê a estante (desejos)');
    assert(r.data.books.find((b) => b.title === 'Livro Prioritário').rating === 4,
      'comunidade: amigo vê avaliação e resenha');
    assert(r.data.counts.want >= 1 && r.data.counts.read >= 1, 'comunidade: contadores da estante do amigo');

    // somente leitura de verdade: amigo não escreve em dado alheio
    r = await beto('PATCH', `/api/books/${desejoId}`, { possession: 'owned' });
    assert(r.status === 404, 'comunidade: amigo não altera livro alheio');
    r = await beto('DELETE', `/api/books/${desejoId}`);
    assert(r.status === 404, 'comunidade: amigo não remove livro alheio');

    r = await beto('GET', '/api/community/feed');
    const types = r.data.events.map((e) => e.type);
    assert(types.includes('added_want') && types.includes('started_reading') &&
      types.includes('finished_reading'), 'comunidade: feed mostra desejo, início e fim de leitura');
    assert(r.data.events.find((e) => e.type === 'finished_reading').rating === 4,
      'comunidade: feed mostra a nota ao terminar');

    // privacidade: ocultar desejos some da estante e do feed
    r = await ana('PUT', '/api/community/privacy', { show_want: false });
    assert(r.data.privacy.show_want === false, 'comunidade: privacidade salva');
    r = await beto('GET', `/api/community/friends/${anaId}/shelf`);
    assert(!r.data.books.some((b) => b.title === 'Desejo Novo') && r.data.counts.want === null,
      'comunidade: aba oculta some da estante do amigo');
    r = await beto('GET', '/api/community/feed');
    assert(!r.data.events.some((e) => e.type === 'added_want'),
      'comunidade: evento de aba oculta some do feed');
    await ana('PUT', '/api/community/privacy', { show_want: true });

    // recusar e desfazer amizade
    const caio = client();
    await caio('POST', '/api/register', { name: 'Caio', email: 'caio@exemplo.com', password: 'senha-forte-4' });
    const caioId = (await caio('GET', '/api/me')).data.user.id;
    await caio('POST', '/api/community/friends/request', { email: 'ana@exemplo.com' });
    r = await ana('POST', `/api/community/friends/${caioId}/reject`);
    assert(r.status === 200, 'comunidade: recusar pedido');
    r = await caio('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.status === 403, 'comunidade: recusado não vê a estante');
    await caio('POST', '/api/community/friends/request', { user_id: anaId });
    await ana('POST', `/api/community/friends/${caioId}/accept`);
    r = await caio('DELETE', `/api/community/friends/${anaId}`);
    assert(r.status === 200, 'comunidade: desfazer amizade');
    r = await caio('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.status === 403, 'comunidade: após desfazer, estante volta a ser privada');

    // ---------- foto de perfil + menu da conta ----------
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    r = await ana('GET', '/api/me');
    assert(r.data.user.avatar_url === null, 'foto: sem foto, avatar_url é null (vale a inicial)');
    r = await ana('PUT', '/api/me/photo', { photo: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' });
    assert(r.status === 400, 'foto: tipo inválido é recusado');
    r = await ana('PUT', '/api/me/photo', { photo: 'data:image/png;base64,' + 'A'.repeat(300 * 1024) });
    assert(r.status === 400 || r.status === 413, 'foto: imagem grande demais é recusada');
    r = await ana('PUT', '/api/me/photo', { photo: png1x1 });
    assert(r.status === 200 && r.data.user.avatar_url.includes(`/api/users/${anaId}/photo?v=`),
      'foto: upload salva e devolve avatar_url');
    const anaAvatar = r.data.user.avatar_url;
    r = await ana('GET', '/api/me');
    assert(r.data.user.avatar_url === anaAvatar, 'foto: /api/me mantém a foto');
    r = await beto('GET', anaAvatar);
    assert(r.status === 200 && r.headers.get('content-type') === 'image/png',
      'foto: amigo carrega a imagem pela rota do avatar');
    r = await beto('GET', '/api/community');
    assert(r.data.friends[0].avatar_url === anaAvatar, 'foto: aparece na lista de amigos');
    r = await beto('GET', '/api/community/search?q=ana');
    assert(r.data.results[0].avatar_url === anaAvatar, 'foto: aparece na busca de pessoas');
    r = await beto('GET', '/api/community/feed');
    assert(r.data.events.length && r.data.events[0].avatar_url === anaAvatar,
      'foto: aparece no feed de atividade');
    r = await beto('GET', `/api/community/friends/${anaId}/shelf`);
    assert(r.data.person.avatar_url === anaAvatar, 'foto: aparece na estante do amigo');
    // troca de foto gera nova versão (cache não segura a antiga)
    const jpegMin = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
    r = await ana('PUT', '/api/me/photo', { photo: jpegMin });
    assert(r.status === 200 && r.data.user.avatar_url !== anaAvatar, 'foto: trocar gera nova versão');
    r = await beto('GET', r.data.user.avatar_url);
    assert(r.status === 200 && r.headers.get('content-type') === 'image/jpeg', 'foto: nova imagem é servida');
    r = await ana('DELETE', '/api/me/photo');
    assert(r.status === 200 && r.data.user.avatar_url === null, 'foto: remover volta para a inicial');
    r = await beto('GET', `/api/users/${anaId}/photo`);
    assert(r.status === 404, 'foto: removida não é mais servida');
    r = await client()('GET', `/api/users/${anaId}/photo`); // cliente novo, sem sessão
    assert(r.status === 401, 'foto: sem login não acessa avatar');
    // menu expansível no HTML servido (sem botões soltos no topo)
    const html = await (await fetch(BASE + '/')).text();
    assert(html.includes('id="account-trigger"') && html.includes('id="account-menu"'),
      'menu: avatar/nome abre menu expansível');
    assert(html.includes('id="photo-btn"') && html.includes('id="photo-remove"') &&
      html.includes('id="import-btn"') && html.includes('id="privacy-btn"') &&
      html.includes('id="theme-btn"') && html.includes('id="logout"'),
      'menu: foto, importar, privacidade, tema e sair dentro do menu');
    // busca de livros ao vivo: sem botão, resultados conforme digita
    // (debounce + cache + cancelamento); apagar o texto limpa os resultados
    const appJs = await (await fetch(BASE + '/app.js')).text();
    assert(!html.includes('id="search-btn"'),
      'busca: sem botão Buscar, é ao vivo');
    assert(appJs.includes("$('#search').addEventListener('input', onSearchInput)") &&
      appJs.includes('function clearSearch()') &&
      appJs.includes('searchTimer = setTimeout(doSearch, SEARCH_DEBOUNCE_MS)') &&
      appJs.includes('AbortController') &&
      appJs.includes('searchCache'),
      'busca: digitar busca com debounce/cache e limpar o campo apaga resultados de livros');
    assert(appJs.includes("$('#people-q').addEventListener('input', onPeopleInput)") &&
      appJs.includes('function clearPeopleSearch()'),
      'busca: limpar o campo apaga resultados de pessoas');
    // busca de livros só em português: catálogo VTEX com Idioma=Português
    // como fonte principal; Google só com idioma explícito e Open Library
    // só obra cuja única língua é português (título original não entra)
    const serverJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
    assert(serverJs.includes("vtexSearchCatalog('www.livrariascuritiba.com.br'") &&
      serverJs.includes("specValue(p, ['Idioma'])"),
      'busca: catálogo brasileiro filtrando Idioma=Português');
    assert(serverJs.includes("String(it.volumeInfo.language || '').toLowerCase().startsWith('pt')") &&
      !serverJs.includes("it.volumeInfo.language || 'pt'"),
      'busca: Google Books só com idioma português explícito');
    assert(serverJs.includes("d.language.length === 1 && d.language[0] === 'por'"),
      'busca: Open Library só obra exclusivamente em português');
    // busca: posse e leitura independentes — lido sem ter NUNCA é
    // "Você já tem" (só possession owned); desejos é "Na sua lista";
    // selo recalculado da lista atual (cache não mostra posse velha) e
    // casamento exige título + sobrenome do autor
    assert(appJs.includes("if (r.saved.possession === 'owned') parts.push('Você já tem')") &&
      appJs.includes("else if (r.saved.possession === 'want') parts.push('Na sua lista')") &&
      appJs.includes("if (r.saved.reading === 'read') parts.push('Já lido')") &&
      appJs.includes('results.forEach(refreshSaved)'),
      'busca: lido sem ter mostra Já lido (não já tem) e selo não fica velho no cache');
    assert(serverJs.includes('surname(b.authors) === surname(r.authors)') &&
      serverJs.includes('id: saved.id, possession: saved.possession, reading: saved.reading'),
      'busca: casamento por título+autor, saved com posse/leitura reais');
    // Comprei: move na hora para Tenho (otimista) e avisa se o servidor falhar
    assert(appJs.includes("patchBook(book.id, { possession: 'owned' }, { optimistic: true })") &&
      appJs.includes('foi para a aba Tenho') &&
      appJs.includes('Não consegui marcar como comprado'),
      'comprei: sai de A comprar, entra em Tenho e erro não é silencioso');

    // capas: casamento estrito título+autor (autor diferente, kit/box e
    // volume diferente rejeitados) e revalidação das capas já salvas
    assert(serverJs.includes('function coverMatchScore(title, authors, productName, productAuthors)') &&
      serverJs.includes("for (const w of ['kit', 'box', 'completa', 'completo'])") &&
      serverJs.includes('if (!prodSurnames.includes(sn)) return null;'),
      'capas: exige título + sobrenome do autor, rejeita kit/box');
    assert(serverJs.includes("app.post('/api/books/revalidate-covers'") &&
      serverJs.includes("action: 'replaced'") && serverJs.includes("action: 'removed'"),
      'capas: rota de revalidação troca/remove capa que não corresponde');
    assert(html.includes('id="covers-btn"') &&
      appJs.includes("api('/api/books/revalidate-covers', { method: 'POST' })"),
      'capas: botão Corrigir capas no menu da conta');
    r = await client()('POST', '/api/books/revalidate-covers');
    assert(r.status === 401, 'capas: revalidação exige login');

    r = await ana('DELETE', `/api/books/${bookId}`);
    assert(r.status === 200, 'remover livro');
    console.log('\nTodos os testes passaram.');
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
