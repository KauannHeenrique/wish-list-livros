'use strict';
const $ = (s) => document.querySelector(s);
const brl = (cents) => cents == null ? '' :
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let user = null;
let books = [];
let tab = 'want';
let recommendations = null; // só aparece depois de clicar em gerar

async function api(path, options = {}) {
  const r = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}

// ---------- autenticação ----------
let registerMode = false;
$('#auth-toggle').addEventListener('click', () => {
  registerMode = !registerMode;
  $('#auth-title').textContent = registerMode ? 'Criar conta' : 'Entrar';
  $('#auth-submit').textContent = registerMode ? 'Criar conta' : 'Entrar';
  $('#name-field').hidden = !registerMode;
  $('#auth-toggle').textContent = registerMode ? 'Já tem conta? Entrar' : 'Não tem conta? Criar conta';
});
$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const { user: u } = await api(registerMode ? '/api/register' : '/api/login', {
      method: 'POST',
      body: { name: f.get('name'), email: f.get('email'), password: f.get('password') },
    });
    user = u;
    await enterApp();
  } catch (err) {
    $('#auth-error').textContent = err.message;
    $('#auth-error').hidden = false;
  }
});
$('#import-btn').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const r = await api('/api/books/import', { method: 'POST', body: data });
    await loadBooks();
    alert(`Importação concluída: ${r.imported} livro(s) adicionado(s)` +
      (r.skipped ? `, ${r.skipped} já estava(m) na sua lista e foi(ram) ignorado(s).` : '.'));
  } catch (err) {
    alert('Não consegui importar: ' + err.message);
  }
});
$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  location.reload();
});

async function enterApp() {
  $('#auth').hidden = true;
  $('#app').hidden = false;
  $('#userbar').hidden = false;
  $('#username').textContent = user.name || user.email;
  await loadBooks();
}
async function loadBooks() {
  books = (await api('/api/books')).books;
  render();
}

// ---------- ordenação: séries numeradas em sequência (Rangers 1..15) ----------
function seriesKey(title) {
  const m = title.match(/^(.*?)[\s:.-]*(\d+)\s*[-–—:]/) || title.match(/^(.*?)\s(\d+)$/);
  return m ? [m[1].trim().toLowerCase(), Number(m[2])] : [title.toLowerCase(), 0];
}
function sortBooks(list) {
  return [...list].sort((a, b) => {
    const [sa, na] = seriesKey(a.title);
    const [sb, nb] = seriesKey(b.title);
    return sa.localeCompare(sb, 'pt-BR') || na - nb ||
      a.title.localeCompare(b.title, 'pt-BR', { numeric: true });
  });
}

const inTab = (b) =>
  tab === 'want' ? b.possession === 'want' :
  tab === 'owned' ? b.possession === 'owned' :
  tab === 'read' ? b.reading === 'read' : false;

function coverHtml(b) {
  return b.cover_url
    ? `<img src="${esc(b.cover_url)}" alt="Capa de ${esc(b.title)}" loading="lazy">`
    : '<div class="no-cover">📖</div>';
}
function starsHtml(rating) {
  return rating ? `<div class="stars">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</div>` : '';
}

function render() {
  $('#count-want').textContent = books.filter((b) => b.possession === 'want').length;
  $('#count-owned').textContent = books.filter((b) => b.possession === 'owned').length;
  $('#count-read').textContent = books.filter((b) => b.reading === 'read').length;
  document.querySelectorAll('.tabs button').forEach((btn) =>
    btn.classList.toggle('active', btn.dataset.tab === tab));

  const isSuggestions = tab === 'suggestions';
  $('#suggestions').hidden = !isSuggestions;
  $('#list').hidden = isSuggestions;
  $('#empty').hidden = true;
  $('#total').hidden = true;
  if (isSuggestions) return renderRecommendations();

  const list = sortBooks(books.filter(inTab));
  if (tab === 'want') {
    const total = list.reduce((sum, b) => sum + (b.price_cents || 0), 0);
    $('#total').textContent = `Total da lista: ${brl(total)}`;
    $('#total').hidden = !list.length;
  }
  $('#empty').textContent = {
    want: 'Nenhum livro a comprar. Busque acima para adicionar.',
    owned: 'Você ainda não marcou nenhum livro como seu.',
    read: 'Nenhum livro lido ainda. Você pode adicionar um lido mesmo sem ter o livro.',
  }[tab];
  $('#empty').hidden = list.length > 0;

  $('#list').innerHTML = list.map((b) => `
    <article class="book" data-id="${b.id}">
      ${coverHtml(b)}
      <div>
        <h3>${esc(b.title)}</h3>
        <p class="authors">${esc(b.authors)}</p>
        ${tab === 'want' && b.price_cents != null ? `<span class="price">${brl(b.price_cents)}</span>` : ''}
        ${starsHtml(b.rating)}
        <div class="actions">
          ${tab === 'want' ? `<button data-act="bought">✓ Comprei</button>` : ''}
          ${tab === 'owned' ? `<button data-act="read">Lido</button>` : ''}
          ${tab === 'read' ? `<label style="margin:0"><input type="checkbox" data-act="own" ${b.possession === 'owned' ? 'checked' : ''} style="width:auto"> Tenho</label>` : ''}
          <button data-act="detail">Detalhes</button>
          <button data-act="remove" title="Remover">🗑</button>
        </div>
      </div>
    </article>`).join('');
}

async function patchBook(id, fields) {
  const { book } = await api(`/api/books/${id}`, { method: 'PATCH', body: fields });
  books = books.map((b) => (b.id === book.id ? book : b));
  render();
  return book;
}

$('#list').addEventListener('click', async (e) => {
  const card = e.target.closest('.book');
  if (!card) return;
  const book = books.find((b) => b.id === Number(card.dataset.id));
  const act = e.target.dataset.act;
  if (!act || act === 'detail') return openDetail(book);
  if (act === 'bought') patchBook(book.id, { possession: 'owned' });
  if (act === 'read') openDetail(book, { focusRating: true });
  if (act === 'remove' && confirm(`Remover “${book.title}” da sua estante?`)) {
    await api(`/api/books/${book.id}`, { method: 'DELETE' });
    books = books.filter((b) => b.id !== book.id);
    render();
  }
});
$('#list').addEventListener('change', (e) => {
  if (e.target.dataset.act !== 'own') return;
  const card = e.target.closest('.book');
  patchBook(Number(card.dataset.id), { possession: e.target.checked ? 'owned' : 'none' });
});

document.querySelectorAll('.tabs button').forEach((btn) =>
  btn.addEventListener('click', () => { tab = btn.dataset.tab; render(); }));

// ---------- detalhe / avaliação ----------
let detailBook = null;
let detailRating = 0;
function openDetail(book, { focusRating = false } = {}) {
  detailBook = book;
  detailRating = book.rating || 0;
  $('#detail-body').innerHTML = `
    ${book.cover_url ? `<img class="cover" src="${esc(book.cover_url)}" alt="">` : ''}
    <h2>${esc(book.title)}</h2>
    <p class="authors">${esc(book.authors)}</p>
    ${book.price_cents != null ? `<p class="price">${brl(book.price_cents)}</p>` : ''}
    <p>${esc(book.description || 'Sem descrição salva para este livro.')}</p>
    <div style="clear:both"></div>
    <label>Posse
      <select id="d-possession">
        <option value="want" ${book.possession === 'want' ? 'selected' : ''}>A comprar</option>
        <option value="owned" ${book.possession === 'owned' ? 'selected' : ''}>Tenho</option>
        <option value="none" ${book.possession === 'none' ? 'selected' : ''}>Não tenho</option>
      </select>
    </label>
    <label>Leitura
      <select id="d-reading">
        <option value="unread" ${book.reading === 'unread' ? 'selected' : ''}>Não li</option>
        <option value="reading" ${book.reading === 'reading' ? 'selected' : ''}>Lendo</option>
        <option value="read" ${book.reading === 'read' || focusRating ? 'selected' : ''}>Lido</option>
      </select>
    </label>
    <h3>Sua avaliação</h3>
    <div class="rate" id="d-stars">${[1, 2, 3, 4, 5].map((n) =>
      `<button type="button" data-n="${n}" class="${n <= detailRating ? 'on' : ''}">★</button>`).join('')}</div>
    <label>O que você achou?
      <textarea id="d-review" rows="3">${esc(book.review)}</textarea>
    </label>
    <h3>Comparar preços</h3>
    <div id="d-offers"><button id="d-prices" class="primary">Ver preços nas lojas</button></div>
    <p style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="d-save" class="primary">Salvar</button>
      <button id="d-remove">Remover da estante</button>
    </p>`;
  $('#detail').showModal();

  $('#d-stars').addEventListener('click', (e) => {
    if (!e.target.dataset.n) return;
    detailRating = Number(e.target.dataset.n);
    document.querySelectorAll('#d-stars button').forEach((b) =>
      b.classList.toggle('on', Number(b.dataset.n) <= detailRating));
  });
  $('#d-save').addEventListener('click', async () => {
    await patchBook(detailBook.id, {
      possession: $('#d-possession').value,
      reading: $('#d-reading').value,
      rating: detailRating || null,
      review: $('#d-review').value,
    });
    $('#detail').close();
  });
  $('#d-remove').addEventListener('click', async () => {
    if (!confirm(`Remover “${detailBook.title}” da sua estante?`)) return;
    await api(`/api/books/${detailBook.id}`, { method: 'DELETE' });
    books = books.filter((b) => b.id !== detailBook.id);
    $('#detail').close();
    render();
  });
  $('#d-prices').addEventListener('click', async () => {
    $('#d-offers').innerHTML = '<p class="hint">Consultando lojas…</p>';
    try {
      const { offers, cheapest } = await api(
        `/api/prices?title=${encodeURIComponent(book.title)}&authors=${encodeURIComponent(book.authors)}`);
      $('#d-offers').innerHTML = `<ul class="offers">${offers.map((o) => `
        <li class="${o.store === cheapest ? 'cheapest' : ''}">
          <a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.store)}</a>
          <span>${o.price_cents != null ? `<span class="price">${brl(o.price_cents)}</span>` : '<span class="hint">ver no site</span>'}
          ${o.store === cheapest ? '<span class="tag">mais em conta</span>' : ''}</span>
        </li>`).join('')}</ul>`;
    } catch (err) {
      $('#d-offers').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  });
  if (focusRating) $('#d-stars').scrollIntoView({ behavior: 'smooth' });
}
$('#detail-close').addEventListener('click', () => $('#detail').close());

// ---------- busca (só português) ----------
async function doSearch() {
  const q = $('#search').value.trim();
  if (!q) return;
  $('#search-hint').textContent = 'Buscando edições em português…';
  try {
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
    $('#search-hint').textContent = results.length ? '' : 'Nada encontrado em português para essa busca.';
    $('#search-results').innerHTML = results.map((r, i) => `
      <article class="book">
        ${coverHtml(r)}
        <div>
          <h3>${esc(r.title)}</h3>
          <p class="authors">${esc(r.authors)}</p>
          ${r.price_cents != null ? `<span class="price">${brl(r.price_cents)}</span>` : ''}
          <div class="actions">
            ${r.saved
              ? `<span class="tag">${r.saved.possession === 'owned' ? 'Você já tem' : r.saved.reading === 'read' ? 'Já lido' : 'Na lista'}</span>`
              : `<button data-add="${i}" data-mode="want">A comprar</button>
                 <button data-add="${i}" data-mode="owned">Já tenho</button>
                 <button data-add="${i}" data-mode="read">Já li (não tenho)</button>`}
          </div>
        </div>
      </article>`).join('');
    $('#search-results').onclick = async (e) => {
      const btn = e.target.closest('[data-add]');
      if (!btn) return;
      const r = results[Number(btn.dataset.add)];
      const mode = btn.dataset.mode;
      try {
        const { book } = await api('/api/books', {
          method: 'POST',
          body: {
            ...r,
            possession: mode === 'read' ? 'none' : mode,
            reading: mode === 'read' ? 'read' : 'unread',
          },
        });
        books.push(book);
        btn.parentElement.innerHTML = '<span class="tag">Adicionado ✓</span>';
        render();
      } catch (err) { alert(err.message); }
    };
  } catch (err) {
    $('#search-hint').textContent = err.message;
  }
}
$('#search-btn').addEventListener('click', doSearch);
$('#search').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

// ---------- sugestões ----------
function renderRecommendations() {
  const box = $('#rec-list');
  if (recommendations === null) { box.innerHTML = ''; return; }
  box.innerHTML = recommendations.length ? recommendations.map((r) => `
    <article class="book">
      ${coverHtml(r)}
      <div>
        <h3>${esc(r.title)}</h3>
        <p class="authors">${esc(r.authors)}</p>
        <p class="hint">${esc(r.reason)}</p>
        <div class="actions">
          <button data-rec-add="${r.id}">A comprar</button>
          <button data-rec-prices="${r.id}">Comparar preços</button>
          <button data-rec-dismiss="${r.id}">Descartar</button>
        </div>
        <div id="rec-offers-${r.id}"></div>
      </div>
    </article>`).join('')
    : '<p class="empty">Nenhuma sugestão nova. Clique em gerar de novo mais tarde.</p>';
}
$('#generate').addEventListener('click', async () => {
  $('#generate').disabled = true;
  $('#generate').textContent = 'Gerando…';
  try {
    recommendations = (await api('/api/recommendations/generate', { method: 'POST' })).recommendations;
    renderRecommendations();
  } catch (err) { alert(err.message); }
  $('#generate').disabled = false;
  $('#generate').textContent = 'Gerar recomendações';
});
$('#rec-list').addEventListener('click', async (e) => {
  const addId = e.target.dataset.recAdd;
  const dismissId = e.target.dataset.recDismiss;
  const pricesId = e.target.dataset.recPrices;
  if (addId) {
    const r = recommendations.find((x) => x.id === Number(addId));
    try {
      const { book } = await api('/api/books', { method: 'POST', body: { ...r, possession: 'want' } });
      books.push(book);
      await api(`/api/recommendations/${r.id}/dismiss`, { method: 'POST' });
      recommendations = recommendations.filter((x) => x.id !== r.id);
      render();
    } catch (err) { alert(err.message); }
  }
  if (dismissId) {
    await api(`/api/recommendations/${dismissId}/dismiss`, { method: 'POST' });
    recommendations = recommendations.filter((x) => x.id !== Number(dismissId));
    renderRecommendations();
  }
  if (pricesId) {
    const r = recommendations.find((x) => x.id === Number(pricesId));
    const box = $(`#rec-offers-${r.id}`);
    box.innerHTML = '<p class="hint">Consultando lojas…</p>';
    try {
      const { offers, cheapest } = await api(
        `/api/prices?title=${encodeURIComponent(r.title)}&authors=${encodeURIComponent(r.authors)}`);
      box.innerHTML = `<ul class="offers">${offers.map((o) => `
        <li class="${o.store === cheapest ? 'cheapest' : ''}">
          <a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.store)}</a>
          <span>${o.price_cents != null ? `<span class="price">${brl(o.price_cents)}</span>` : '<span class="hint">ver no site</span>'}
          ${o.store === cheapest ? '<span class="tag">mais em conta</span>' : ''}</span>
        </li>`).join('')}</ul>`;
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }
});

// ---------- início ----------
api('/api/me').then(async ({ user: u }) => { user = u; await enterApp(); }).catch(() => {});
