'use strict';
/* Meu Acervo Virtual — porte fiel do app Muse para o site standalone */
const $ = (s) => document.querySelector(s);
const brl = (cents) => cents == null ? '' :
  'R$ ' + (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICON = {
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  bookOpen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.6 2.6 21.4 11.4a2 2 0 0 1 0 2.8l-7.2 7.2a2 2 0 0 1-2.8 0L2.6 12.6A2 2 0 0 1 2 11.2V4a2 2 0 0 1 2-2h7.2a2 2 0 0 1 1.4.6z"/><circle cx="7.5" cy="7.5" r="1"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
};

let user = null;
let books = [];
let tab = 'want';
let sortMode = 'priority';
let recommendations = null; // só aparece depois de clicar em gerar
let enrichTried = false;
let filter = 'all';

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

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

// ---------- avatar / foto de perfil ----------
const initialOf = (name) => (name || '?').trim().charAt(0).toUpperCase() || '?';
function avatarHtml(person, cls = '') {
  const name = person?.name || person?.user_name || '?';
  return person?.avatar_url
    ? `<span class="avatar ${cls}" aria-hidden="true"><img src="${esc(person.avatar_url)}" alt=""></span>`
    : `<span class="avatar ${cls}" aria-hidden="true">${esc(initialOf(name))}</span>`;
}
function paintAvatar(el, person) {
  el.innerHTML = person?.avatar_url
    ? `<img src="${esc(person.avatar_url)}" alt="">` : esc(initialOf(person?.name || person?.email));
}
function renderAccount() {
  $('#account-name').textContent = user.name || user.email;
  $('#menu-name').textContent = user.name || user.email;
  $('#menu-email').textContent = user.email;
  paintAvatar($('#avatar'), user);
  paintAvatar($('#menu-avatar'), user);
  $('#photo-btn-label').textContent = user.avatar_url ? 'Trocar foto de perfil' : 'Colocar foto de perfil';
  $('#photo-remove').hidden = !user.avatar_url;
}

// ---------- menu expansível da conta ----------
const accountMenu = $('#account-menu');
const accountTrigger = $('#account-trigger');
function setMenu(open) {
  accountMenu.hidden = !open;
  accountTrigger.setAttribute('aria-expanded', String(open));
}
accountTrigger.addEventListener('click', () => setMenu(accountMenu.hidden));
document.addEventListener('click', (e) => {
  if (!accountMenu.hidden && !e.target.closest('.account-bar')) setMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !accountMenu.hidden) {
    setMenu(false);
    accountTrigger.focus();
  }
});
accountMenu.addEventListener('click', (e) => {
  if (e.target.closest('.account-menu-item')) setMenu(false);
});
$('#covers-btn').addEventListener('click', async () => {
  try {
    toast('Rechecando as capas dos seus livros…');
    const r = await api('/api/books/revalidate-covers', { method: 'POST' });
    books = r.books;
    render();
    const changed = r.filled + r.replaced + r.removed;
    toast(changed
      ? `Capas corrigidas: ${r.replaced} trocada(s), ${r.filled} preenchida(s), ${r.removed} removida(s).`
      : 'Capas conferidas: nenhuma precisou de correção.');
  } catch (err) { toast('Não consegui corrigir as capas: ' + err.message); }
});
$('#privacy-btn').addEventListener('click', () => {
  shelf = null;
  $('#friend-shelf').hidden = true;
  $('#community-main').hidden = false;
  tab = 'community';
  filter = 'all';
  render();
  setCview('privacy');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// foto: redimensiona/comprime no aparelho (quadrado ~256px JPEG) e envia
// como data URL pequena; o servidor valida tipo e tamanho e guarda no banco.
async function photoToDataUrl(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let source = bitmap;
  if (!source) {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }
  const side = Math.min(source.width, source.height);
  const sx = (source.width - side) / 2;
  const sy = (source.height - side) / 2;
  for (const [size, quality] of [[256, 0.85], [256, 0.7], [192, 0.7], [160, 0.6]]) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    canvas.getContext('2d').drawImage(source, sx, sy, side, side, 0, 0, size, size);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    if (blob && blob.size <= 170 * 1024) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }
  }
  throw new Error('Não consegui comprimir essa foto. Tente outra imagem.');
}
$('#photo-btn').addEventListener('click', () => $('#photo-file').click());
$('#photo-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    toast('Enviando foto…');
    const photo = await photoToDataUrl(file);
    user = (await api('/api/me/photo', { method: 'PUT', body: { photo } })).user;
    renderAccount();
    toast('Foto de perfil atualizada!');
  } catch (err) {
    toast('Não consegui colocar a foto: ' + err.message);
  }
});
$('#photo-remove').addEventListener('click', async () => {
  try {
    user = (await api('/api/me/photo', { method: 'DELETE' })).user;
    renderAccount();
    toast('Foto removida.');
  } catch (err) { toast(err.message); }
});

// ---------- tema ----------
$('#theme-btn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('livros-theme', next);
});

// ---------- autenticação ----------
let registerMode = false;
$('#auth-toggle').addEventListener('click', () => {
  registerMode = !registerMode;
  $('#auth-title').textContent = registerMode ? 'Criar conta' : 'Entrar';
  $('#auth-submit').textContent = registerMode ? 'Criar conta' : 'Entrar';
  $('#name-field').hidden = !registerMode;
  $('#auth-toggle').textContent = registerMode ? 'Já tem conta? Entrar' : 'Não tem conta? Criar conta';
  $('#auth-error').hidden = true;
});
$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#auth-submit').disabled = true;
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
  } finally {
    $('#auth-submit').disabled = false;
  }
});
$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

async function enterApp() {
  $('#auth').hidden = true;
  $('#app').hidden = false;
  renderAccount();
  await loadBooks();
  loadCommunity();
  maybeEnrich();
}
async function loadBooks() {
  books = (await api('/api/books')).books;
  render();
}
// capas/sinopses que faltam (ex.: livros importados) são buscadas sozinhas
async function maybeEnrich() {
  if (enrichTried) return;
  if (!books.some((b) => !b.cover_url || !b.description)) return;
  enrichTried = true;
  try {
    const r = await api('/api/books/enrich', { method: 'POST' });
    if (r.enriched) { books = r.books; render(); }
  } catch { /* capa tipográfica resolve */ }
}

// ---------- importar JSON ----------
$('#import-btn').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const r = await api('/api/books/import', { method: 'POST', body: data });
    await loadBooks();
    toast(`Importação concluída: ${r.imported} livro(s) adicionado(s)` +
      (r.skipped ? `, ${r.skipped} já estava(m) na lista.` : '.'));
    enrichTried = false;
    maybeEnrich();
  } catch (err) {
    toast('Não consegui importar: ' + err.message);
  }
});

// ---------- ordenação (séries em sequência; Rangers 1–15 em ordem de leitura) ----------
function seriesInfo(title) {
  const t = title.toLowerCase();
  if (t.includes('rangers')) {
    let m = t.match(/a origem\s*(\d+)/);
    if (m) return ['rangers', Number(m[1])];                    // Origem 1–2 → leitura 1–2
    if (t.includes('clã da raposa') || t.includes('cla da raposa')) return ['rangers', 15];
    m = t.match(/rangers\s*(\d+)/);
    if (m) return ['rangers', Number(m[1]) + 2];               // Rangers 1–12 → leitura 3–14
    return ['rangers', 99];
  }
  const m = title.match(/^(.*?)[\s:.-]*(\d+)\s*[-–—:]/) || title.match(/^(.*?)\s(\d+)$/);
  return m ? [m[1].trim().toLowerCase(), Number(m[2])] : [t, 0];
}
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
function sortBooks(list) {
  const bySeries = (a, b) => {
    const [sa, na] = seriesInfo(a.title);
    const [sb, nb] = seriesInfo(b.title);
    return sa.localeCompare(sb, 'pt-BR') || na - nb ||
      a.title.localeCompare(b.title, 'pt-BR', { numeric: true });
  };
  const sorted = [...list];
  if (sortMode === 'recent') sorted.sort((a, b) => b.id - a.id);
  else if (sortMode === 'price') sorted.sort((a, b) =>
    (a.price_cents ?? Infinity) - (b.price_cents ?? Infinity) || bySeries(a, b));
  else if (sortMode === 'title') sorted.sort(bySeries);
  else sorted.sort((a, b) =>
    (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3) || bySeries(a, b));
  return sorted;
}
$('#sort').addEventListener('change', (e) => { sortMode = e.target.value; render(); });

// ---------- contadores (posse × leitura sobrepostos, como no app) ----------
const counts = () => ({
  want: books.filter((b) => b.possession === 'want').length,
  owned: books.filter((b) => b.possession === 'owned').length,
  read: books.filter((b) => b.reading === 'read').length,
});
const inTab = (b) =>
  tab === 'want' ? b.possession === 'want' :
  tab === 'owned' ? b.possession === 'owned' :
  tab === 'read' ? b.reading === 'read' : false;

function coverHtml(b) {
  if (b.cover_url) {
    return `<div class="cover"><img src="${esc(b.cover_url)}" alt="Capa de ${esc(b.title)}" loading="lazy"
      onerror="this.parentElement.innerHTML=window.__typoCover(this.dataset.t,this.dataset.a)"
      data-t="${esc(b.title)}" data-a="${esc(b.authors)}"></div>`;
  }
  return `<div class="cover">${typoCover(b.title, b.authors)}</div>`;
}
const COVER_COLORS = ['#1d4d3b', '#7a3b2e', '#2e4a7a', '#6b4e12', '#4a2e6b', '#14532d', '#8a3324'];
function typoCover(title, authors) {
  let hash = 0;
  for (const ch of String(title || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `<div class="cover-typographic" style="--cover-bg:${COVER_COLORS[hash % COVER_COLORS.length]}">
    <span class="ct-title">${esc(title)}</span>
    <span class="ct-author">${esc(authors || '')}</span></div>`;
}
window.__typoCover = typoCover;

function chipsHtml(b) {
  const chips = [];
  if (tab === 'want') {
    chips.push('<span class="chip">A comprar</span>');
    if (b.reading === 'read') chips.push('<span class="chip read">Já li</span>');
    if (b.reading === 'reading') chips.push('<span class="chip reading">Lendo</span>');
    if (b.priority === 'high') chips.push('<span class="chip priority-high">★ quero muito</span>');
  } else if (tab === 'owned') {
    chips.push(`<span class="chip">${b.reading === 'reading' ? 'Lendo' : b.reading === 'read' ? 'Lido' : 'Na estante'}</span>`);
  } else if (tab === 'community') {
    const n = community.friends.length;
    const pending = community.pending_received.length;
    big = n ? `${n} amigo(s)` : 'Nenhum amigo ainda';
    sub = pending ? `${pending} pedido(s) de amizade esperando você`
      : n ? 'Veja o que seus amigos leem, querem e avaliaram.'
      : 'Adicione alguém pelo nome ou e-mail para ver a estante um do outro.';
  } else if (tab === 'read') {
    chips.push(`<span class="chip">${b.possession === 'owned' ? 'Tenho' : b.possession === 'want' ? 'A comprar' : 'Não tenho'}</span>`);
  }
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}
function metaLine(b) {
  return [b.authors, b.year, b.pages ? `${b.pages} págs.` : '']
    .filter(Boolean).join(' · ');
}
function starsHtml(rating) {
  return rating ? `<div class="stars" aria-label="Nota ${rating} de 5">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</div>` : '';
}
function storeName(b) {
  if (b.store_name) return b.store_name;
  if (!b.store_url) return '';
  try { return new URL(b.store_url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function bookCard(b) {
  const showPrice = tab === 'want' && b.price_cents != null;
  const progress = b.reading === 'reading' && b.current_page && b.pages
    ? `<p class="meta">pág. ${b.current_page} de ${b.pages} (${Math.round(b.current_page / b.pages * 100)}%)</p>` : '';
  return `
  <article class="book" data-id="${b.id}" tabindex="0" role="button" aria-label="Abrir ${esc(b.title)}">
    ${coverHtml(b)}
    <div class="book-main">
      <h3>${esc(b.title)}</h3>
      <p class="meta">${esc(metaLine(b) || 'Autor desconhecido')}</p>
      ${chipsHtml(b)}
      ${showPrice ? `<div class="price-line"><span class="price">${brl(b.price_cents)}</span>
        ${b.store_url ? `<a class="store" href="${esc(b.store_url)}" target="_blank" rel="noopener" data-stop>na ${esc(storeName(b))}</a>` : ''}</div>` : ''}
      ${starsHtml(b.rating)}
      ${progress}
      ${b.reading === 'read' && b.review ? `<p class="reason">“${esc(b.review)}”</p>` : ''}
      <div class="book-actions">
        ${tab === 'owned' && b.reading === 'unread' ? `<button class="btn-chip" data-act="start-reading">Começar a ler</button>` : ''}
        ${tab === 'owned' && b.reading !== 'read' ? `<button class="btn-chip primary" data-act="read">${ICON.bookOpen} Lido</button>` : ''}
        ${tab === 'owned' && b.reading === 'read' ? `<button class="btn-chip" data-act="read">★ Avaliar</button>` : ''}
        <span class="confirm-slot"></span>
      </div>
    </div>
    <div class="book-side">
      ${tab === 'want' ? `<label class="check-big" data-stop>
        <input type="checkbox" data-act="bought"><span>Comprei</span></label>` : ''}
      ${tab === 'read' ? `<label class="check-big" data-stop>
        <input type="checkbox" data-act="own" ${b.possession === 'owned' ? 'checked' : ''}><span>Tenho</span></label>` : ''}
      <button class="icon-btn" data-act="remove" title="Remover da estante" aria-label="Remover ${esc(b.title)}">${ICON.trash}</button>
    </div>
  </article>`;
}

const TAB_TITLES = { want: 'Livros a comprar', owned: 'Livros que eu tenho', read: 'Livros lidos' };
const TAB_EMPTY = {
  want: 'Nenhum livro a comprar por aqui. Busque acima para adicionar.',
  owned: 'Sua estante está vazia. Marque “Comprei” num livro da lista ou adicione um que você já tem.',
  read: 'Nenhum livro lido ainda. Dá para adicionar um lido mesmo sem ter o livro.',
};

const HERO_LABEL = {
  want: 'Livros a comprar', owned: 'Livros que eu tenho',
  read: 'Lidos', suggestions: 'Livros a comprar', community: 'Comunidade',
};
const TAB_HINT = {
  want: 'Comprou algum? Marque Comprei que ele pula para Tenho.',
  owned: 'Terminou um livro? Toque em Lido no card para avaliar — ele continua aqui em Tenho e aparece também em Lidos.',
  read: 'Nem todo livro lido é seu: desmarque Tenho nos que você não tem (emprestado, biblioteca…) que eles saem da contagem de Tenho e ficam só aqui.',
};
function renderHero(c, wantTotal) {
  const shelf = books.filter((b) => b.possession === 'owned' && b.reading === 'unread').length;
  const readingOwned = books.filter((b) => b.possession === 'owned' && b.reading === 'reading').length;
  const readOwned = books.filter((b) => b.possession === 'owned' && b.reading === 'read').length;
  const readNotOwned = c.read - readOwned;
  const noPrice = books.filter((b) => b.possession === 'want' && b.price_cents == null).length;
  const rated = books.filter((b) => b.rating);
  const avg = rated.length ? rated.reduce((sum, b) => sum + b.rating, 0) / rated.length : null;
  $('#hero-label').textContent = HERO_LABEL[tab];
  let big = ''; let sub = '';
  if (tab === 'owned') {
    big = c.owned ? `${c.owned} livro(s)` : 'Nenhum ainda';
    sub = c.owned ? `${shelf} na estante · ${readingOwned} lendo · ${readOwned} já lidos`
      : 'Marque Comprei num livro a comprar que ele vem pra cá.';
  } else if (tab === 'community') {
    const n = community.friends.length;
    const pending = community.pending_received.length;
    big = n ? `${n} amigo(s)` : 'Nenhum amigo ainda';
    sub = pending ? `${pending} pedido(s) de amizade esperando você`
      : n ? 'Veja o que seus amigos leem, querem e avaliaram.'
      : 'Adicione alguém pelo nome ou e-mail para ver a estante um do outro.';
  } else if (tab === 'read') {
    big = c.read ? `${c.read} livro(s) lido(s)` : 'Nenhum ainda';
    sub = c.read ? `${readOwned} você tem · ${readNotOwned} você não tem` +
      (avg ? ` · média ${avg.toFixed(1).replace('.', ',')} estrela(s)` : '')
      : 'Marque um livro como lido — tendo ele ou não.';
  } else {
    big = c.want ? brl(wantTotal) : 'Vazio por enquanto';
    sub = c.want ? `${c.want} livro(s) para comprar` +
      (noPrice ? ` · ${noPrice} sem preço anotado` : ' · anote o preço tocando no livro')
      : 'Busque um livro abaixo para começar sua lista.';
  }
  $('#hero-big').textContent = big;
  $('#hero-sub').textContent = sub;
  $('#hero-right').innerHTML =
    `${c.owned} que eu tenho<br>${c.read} lido(s)` +
    (tab !== 'want' && tab !== 'suggestions' && tab !== 'community' && c.want
      ? `<br>${c.want} a comprar · ${brl(wantTotal)}` : '');
}
function renderFilters(c) {
  const box = $('#filters');
  let options = [];
  if (tab === 'owned') {
    const shelf = books.filter((b) => b.possession === 'owned' && b.reading === 'unread').length;
    const reading = books.filter((b) => b.possession === 'owned' && b.reading === 'reading').length;
    const read = books.filter((b) => b.possession === 'owned' && b.reading === 'read').length;
    options = [['all', `Todos (${c.owned})`], ['shelf', `Na estante (${shelf})`],
               ['reading', `Lendo (${reading})`], ['read', `Já lidos (${read})`]];
  } else if (tab === 'read' && c.read) {
    const own = books.filter((b) => b.reading === 'read' && b.possession === 'owned').length;
    options = [['all', `Todos (${c.read})`], ['own', `Tenho (${own})`], ['notown', `Não tenho (${c.read - own})`]];
  }
  box.innerHTML = options.map(([value, label]) =>
    `<button class="filter-pill ${filter === value ? 'active' : ''}" data-filter="${value}">${label}</button>`).join('');
  box.querySelectorAll('[data-filter]').forEach((btn) =>
    btn.addEventListener('click', () => { filter = btn.dataset.filter; render(); }));
  $('#tab-hint').textContent = TAB_HINT[tab] || '';
}
const inFilter = (b) =>
  filter === 'all' ? true :
  filter === 'shelf' ? b.reading === 'unread' :
  filter === 'reading' ? b.reading === 'reading' :
  filter === 'read' ? b.reading === 'read' :
  filter === 'own' ? b.possession === 'owned' :
  filter === 'notown' ? b.possession !== 'owned' : true;

function render() {
  const c = counts();
  $('#count-want').textContent = c.want || '';
  $('#count-owned').textContent = c.owned || '';
  $('#count-read').textContent = c.read || '';
  const wantTotal = books.filter((b) => b.possession === 'want')
    .reduce((sum, b) => sum + (b.price_cents || 0), 0);
  renderHero(c, wantTotal);
  document.querySelectorAll('.tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active);
  });

  const isSuggestions = tab === 'suggestions';
  const isCommunity = tab === 'community';
  $('#suggestions').hidden = !isSuggestions;
  $('#community').hidden = !isCommunity;
  $('#list-section').hidden = isSuggestions || isCommunity;
  $('#add-box').hidden = isSuggestions || isCommunity;
  if (isSuggestions) return renderRecommendations();
  if (isCommunity) {
    if (shelf) renderShelf(); else renderCommunity();
    return;
  }

  renderFilters(c);
  const list = sortBooks(books.filter(inTab).filter(inFilter));
  $('#list-title').textContent = TAB_TITLES[tab];
  $('#empty').textContent = TAB_EMPTY[tab];
  $('#empty').hidden = list.length > 0;
  $('#list').innerHTML = list.map(bookCard).join('');
}

async function patchBook(id, fields, { optimistic = false } = {}) {
  const before = books.find((b) => b.id === id);
  if (optimistic && before) {
    // reflete na tela na hora (ex.: Comprei sai de A comprar e entra em
    // Tenho); se o servidor recusar/falhar, volta ao estado anterior.
    books = books.map((b) => (b.id === id ? { ...b, ...fields } : b));
    render();
  }
  try {
    const { book } = await api(`/api/books/${id}`, { method: 'PATCH', body: fields });
    books = books.map((b) => (b.id === book.id ? book : b));
    render();
    return book;
  } catch (err) {
    if (optimistic && before) {
      books = books.map((b) => (b.id === id ? before : b));
      render();
    }
    throw err;
  }
}
async function removeBook(book) {
  await api(`/api/books/${book.id}`, { method: 'DELETE' });
  books = books.filter((b) => b.id !== book.id);
  render();
  toast(`“${book.title}” removido da estante.`);
}

document.querySelectorAll('.tab').forEach((btn) =>
  btn.addEventListener('click', () => {
    tab = btn.dataset.tab; filter = 'all';
    if (tab !== 'community' && shelf) {
      shelf = null;
      $('#friend-shelf').hidden = true;
      $('#community-main').hidden = false;
    }
    render();
  }));

$('#list').addEventListener('click', async (e) => {
  const card = e.target.closest('.book');
  if (!card) return;
  const book = books.find((b) => b.id === Number(card.dataset.id));
  if (!book) return;
  const actEl = e.target.closest('[data-act]');
  const act = actEl?.dataset.act;
  if (act === 'remove') {
    e.stopPropagation();
    const slot = card.querySelector('.confirm-slot');
    slot.innerHTML = `<span class="confirm-remove">Remover?
      <button class="btn-chip danger" data-confirm-remove>Sim, remover</button>
      <button class="btn-chip" data-cancel-remove>Cancelar</button></span>`;
    actEl.hidden = true;
    slot.querySelector('[data-confirm-remove]').addEventListener('click', (ev) => {
      ev.stopPropagation(); removeBook(book);
    });
    slot.querySelector('[data-cancel-remove]').addEventListener('click', (ev) => {
      ev.stopPropagation(); render();
    });
    return;
  }
  if (act === 'read') { e.stopPropagation(); return openDetail(book, { focusRating: true }); }
  if (act === 'start-reading') {
    e.stopPropagation();
    try {
      await patchBook(book.id, { reading: 'reading' }, { optimistic: true });
      toast(`Boa leitura de “${book.title}”!`);
    } catch (err) { toast('Não consegui salvar: ' + err.message); }
    return;
  }
  if (e.target.closest('[data-stop]')) return; // checkbox Comprei/Tenho trata no change
  openDetail(book);
});
$('#list').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const card = e.target.closest('.book');
  if (card && e.target === card) {
    const book = books.find((b) => b.id === Number(card.dataset.id));
    if (book) openDetail(book);
  }
});
$('#list').addEventListener('change', async (e) => {
  const card = e.target.closest('.book');
  if (!card) return;
  const book = books.find((b) => b.id === Number(card.dataset.id));
  if (e.target.dataset.act === 'bought' && e.target.checked) {
    try {
      await patchBook(book.id, { possession: 'owned' }, { optimistic: true });
      toast(`“${book.title}” foi para a aba Tenho.`);
    } catch (err) {
      toast('Não consegui marcar como comprado: ' + err.message);
    }
  }
  if (e.target.dataset.act === 'own') {
    try {
      await patchBook(book.id,
        { possession: e.target.checked ? 'owned' : 'none' }, { optimistic: true });
    } catch (err) { toast('Não consegui salvar: ' + err.message); }
  }
});

// ---------- detalhe do livro ----------
let detailBook = null;
let detailRating = 0;

function offersHtml(offers, cheapest) {
  return `<ul class="offers">${offers.map((o) => `
    <li class="${o.store === cheapest ? 'cheapest' : ''}">
      <a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.store)}</a>
      <span class="offer-price">
        ${o.price_cents != null ? `<span class="price">${brl(o.price_cents)}</span>` : '<span class="see-store">ver no site</span>'}
        ${o.store === cheapest ? '<span class="tag-cheapest">mais em conta</span>' : ''}
      </span>
    </li>`).join('')}</ul>`;
}
async function loadOffers(box, title, authors) {
  box.innerHTML = '<p class="hint">Consultando lojas confiáveis…</p>';
  try {
    const { offers, cheapest } = await api(
      `/api/prices?title=${encodeURIComponent(title)}&authors=${encodeURIComponent(authors || '')}`);
    box.innerHTML = offersHtml(offers, cheapest);
  } catch (err) {
    box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

function openDetail(book, { focusRating = false } = {}) {
  detailBook = book;
  detailRating = book.rating || 0;
  const reading = focusRating && book.reading !== 'read' ? 'read' : book.reading;
  $('#detail-body').innerHTML = `
    <div class="detail-head">
      ${coverHtml(book)}
      <div>
        <h2>${esc(book.title)}</h2>
        ${metaLine(book) ? `<p class="meta">${esc(metaLine(book))}</p>` : ''}
        ${chipsHtml(book)}
        ${book.price_cents != null ? `<div class="price-line"><span class="price">${brl(book.price_cents)}</span>
          ${storeName(book) ? `<span class="store">${esc(storeName(book))}</span>` : ''}</div>` : ''}
        ${starsHtml(book.rating)}
        ${book.store_url ? `<p style="margin:10px 0 0"><a href="${esc(book.store_url)}" target="_blank" rel="noopener">Abrir na loja</a></p>` : ''}
      </div>
    </div>
    ${book.description
      ? `<p class="synopsis">${esc(book.description)}</p>`
      : '<p class="synopsis hint">Sem descrição salva para este livro ainda.</p>'}
    <div class="detail-section">
      <h3>Minha estante</h3>
      <div class="form-row">
        <label>Posse
          <select id="d-possession">
            <option value="want" ${book.possession === 'want' ? 'selected' : ''}>A comprar</option>
            <option value="owned" ${book.possession === 'owned' ? 'selected' : ''}>Tenho</option>
            <option value="none" ${book.possession === 'none' ? 'selected' : ''}>Não tenho</option>
          </select>
        </label>
        <label>Leitura
          <select id="d-reading">
            <option value="unread" ${reading === 'unread' ? 'selected' : ''}>Não li</option>
            <option value="reading" ${reading === 'reading' ? 'selected' : ''}>Lendo</option>
            <option value="read" ${reading === 'read' ? 'selected' : ''}>Lido</option>
          </select>
        </label>
      </div>
      <div class="form-row">
        <label>Prioridade
          <select id="d-priority">
            <option value="" ${!book.priority ? 'selected' : ''}>Sem prioridade</option>
            <option value="high" ${book.priority === 'high' ? 'selected' : ''}>Alta</option>
            <option value="medium" ${book.priority === 'medium' ? 'selected' : ''}>Média</option>
            <option value="low" ${book.priority === 'low' ? 'selected' : ''}>Baixa</option>
          </select>
        </label>
        <label>Página atual
          <input id="d-page" type="number" min="0" value="${book.current_page ?? ''}" placeholder="0">
        </label>
      </div>
    </div>
    <div class="detail-section" id="d-rating-section">
      <h3>Sua avaliação</h3>
      <div class="rate" id="d-stars" role="radiogroup" aria-label="Nota de 1 a 5">${[1, 2, 3, 4, 5].map((n) =>
        `<button type="button" data-n="${n}" class="${n <= detailRating ? 'on' : ''}" aria-label="${n} estrela(s)">★</button>`).join('')}</div>
      <label>O que você achou?
        <textarea id="d-review" rows="3" placeholder="Sua resenha…">${esc(book.review)}</textarea>
      </label>
    </div>
    <div class="detail-section">
      <h3>Comparar preços</h3>
      <div id="d-offers"><button id="d-prices" class="btn-chip">${ICON.tag} Ver preços nas lojas</button></div>
    </div>
    <div class="detail-actions">
      <button id="d-save" class="btn-primary">${focusRating ? 'Marcar como lido e avaliar' : 'Salvar'}</button>
      <button id="d-close-btn" class="btn-chip">Fechar</button>
      <span class="spacer"></span>
      <span id="d-remove-slot"><button id="d-remove" class="btn-chip danger">${ICON.trash} Remover da estante</button></span>
    </div>`;
  const dialog = $('#detail');
  if (!dialog.open) dialog.showModal();

  $('#d-stars').addEventListener('click', (e) => {
    if (!e.target.dataset.n) return;
    detailRating = Number(e.target.dataset.n);
    document.querySelectorAll('#d-stars button').forEach((b) =>
      b.classList.toggle('on', Number(b.dataset.n) <= detailRating));
  });
  $('#d-save').addEventListener('click', async () => {
    const page = $('#d-page').value === '' ? null : Number($('#d-page').value);
    try {
      await patchBook(detailBook.id, {
        possession: $('#d-possession').value,
        reading: $('#d-reading').value,
        priority: $('#d-priority').value || null,
        current_page: Number.isInteger(page) ? page : null,
        rating: detailRating || null,
        review: $('#d-review').value,
      }, { optimistic: true });
      dialog.close();
      toast('Livro atualizado.');
    } catch (err) { toast('Não consegui salvar: ' + err.message); }
  });
  $('#d-close-btn').addEventListener('click', () => dialog.close());
  $('#d-remove').addEventListener('click', () => {
    $('#d-remove-slot').innerHTML = `<span class="confirm-remove">Remover “${esc(detailBook.title)}”?
      <button class="btn-chip danger" id="d-remove-yes">Sim, remover</button>
      <button class="btn-chip" id="d-remove-no">Cancelar</button></span>`;
    $('#d-remove-yes').addEventListener('click', async () => {
      dialog.close();
      await removeBook(detailBook);
    });
    $('#d-remove-no').addEventListener('click', () => openDetail(detailBook));
  });
  $('#d-prices').addEventListener('click', () => loadOffers($('#d-offers'), book.title, book.authors));
  if (focusRating) {
    setTimeout(() => $('#d-rating-section').scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  }
}
$('#detail-close').addEventListener('click', () => $('#detail').close());
$('#detail').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});

// ---------- busca (só português) ----------
// Posse e leitura são independentes: "Você já tem" SÓ quando
// possession === 'owned'. Livro só lido (none/want + read) é "Já lido",
// nunca "já tem"; livro na lista de desejos é "Na sua lista".
function savedTag(r) {
  if (!r.saved) return null;
  const parts = [];
  if (r.saved.possession === 'owned') parts.push('Você já tem');
  else if (r.saved.possession === 'want') parts.push('Na sua lista');
  if (r.saved.reading === 'read') parts.push('Já lido');
  else if (r.saved.reading === 'reading') parts.push('Lendo');
  return parts.join(' · ') || 'Na lista';
}
// O estado salvo é recalculado da lista atual a cada exibição: o cache da
// busca guarda os resultados, mas posse/leitura podem ter mudado depois
// (ex.: desmarcou "Tenho" em Lidos) e o selo não pode ficar velho.
const normTitle = (s) => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const authorSurname = (s) => normTitle(String(s || '').split(',')[0]).split(' ').filter(Boolean).pop() || '';
function refreshSaved(r) {
  const mine = books.find((b) => normTitle(b.title) === normTitle(r.title) &&
    (!authorSurname(b.authors) || !authorSurname(r.authors) ||
      authorSurname(b.authors) === authorSurname(r.authors)));
  r.saved = mine ? { id: mine.id, possession: mine.possession, reading: mine.reading } : null;
  return r;
}
function searchActionsHtml(r, i) {
  if (!r.saved) {
    return `<button class="btn-chip primary" data-add="${i}" data-mode="want">A comprar</button>
            <button class="btn-chip" data-add="${i}" data-mode="owned">Já tenho</button>
            <button class="btn-chip" data-add="${i}" data-mode="read">Já li (não tenho)</button>`;
  }
  const chip = `<span class="chip">${savedTag(r)}</span>`;
  if (r.saved.possession === 'owned') {
    // permite corrigir direto da busca se o registro diz que tem e não tem
    return `${chip} <button class="btn-chip" data-fix="${i}" data-mode="none">Não tenho</button>`;
  }
  if (r.saved.possession === 'want') {
    return `${chip} <button class="btn-chip" data-fix="${i}" data-mode="owned">Já tenho</button>`;
  }
  // lido/lendo sem ter: pode entrar na lista de desejos ou marcar que tem,
  // sem perder o estado de leitura
  return `${chip}
          <button class="btn-chip primary" data-fix="${i}" data-mode="want">A comprar</button>
          <button class="btn-chip" data-fix="${i}" data-mode="owned">Já tenho</button>`;
}
// Busca ao vivo: sem botão, os resultados aparecem conforme digita
// (a partir de 2 caracteres, com debounce). Apagar o texto limpa os
// resultados na hora e volta à lista normal. O contador + AbortController
// invalidam respostas atrasadas: se a pessoa limpar ou continuar digitando
// enquanto uma busca está em andamento, a resposta antiga é ignorada e a
// requisição é cancelada, sem sobrecarregar o servidor. Termos repetidos
// vêm de um cache simples em memória.
const SEARCH_MIN = 2;
const SEARCH_DEBOUNCE_MS = 350;
let searchSeq = 0;
let searchTimer = null;
let searchAbort = null;
let searchInFlightQ = null;
const searchCache = new Map(); // termo normalizado -> resultados
const searchKey = (q) => q.toLowerCase().replace(/\s+/g, ' ');
function clearSearch() {
  searchSeq++;
  clearTimeout(searchTimer);
  if (searchAbort) searchAbort.abort();
  searchAbort = null;
  searchInFlightQ = null;
  $('#search-results').innerHTML = '';
  $('#search-results').onclick = null;
  const hint = $('#search-hint');
  hint.textContent = '';
  hint.hidden = true;
}
function renderSearchResults(results) {
  const hint = $('#search-hint');
  hint.textContent = results.length ? '' : 'Nada encontrado em português para essa busca.';
  hint.hidden = !hint.textContent;
  results.forEach(refreshSaved);
  $('#search-results').innerHTML = results.map((r, i) => `
      <article class="book" data-result="${i}">
        ${coverHtml(r)}
        <div class="book-main">
          <h3>${esc(r.title)}</h3>
          ${metaLine(r) ? `<p class="meta">${esc(metaLine(r))}</p>` : ''}
          ${r.price_cents != null ? `<div class="price-line"><span class="price">${brl(r.price_cents)}</span>
            ${r.store_name ? `<span class="store">${esc(r.store_name)}</span>` : ''}</div>` : ''}
          <div class="book-actions">${searchActionsHtml(r, i)}</div>
        </div>
      </article>`).join('');
  $('#search-results').onclick = async (e) => {
    const fixBtn = e.target.closest('[data-fix]');
    if (fixBtn) {
      // livro já salvo: só muda a posse, preservando leitura/avaliação
      const r = results[Number(fixBtn.dataset.fix)];
      refreshSaved(r);
      if (!r.saved) { renderSearchResults(results); return; }
      fixBtn.disabled = true;
      try {
        await patchBook(r.saved.id, { possession: fixBtn.dataset.mode }, { optimistic: true });
        renderSearchResults(results);
        toast(fixBtn.dataset.mode === 'owned' ? `“${r.title}” foi para a aba Tenho.`
          : fixBtn.dataset.mode === 'want' ? `“${r.title}” entrou na lista A comprar.`
          : `“${r.title}” marcado como não tenho.`);
      } catch (err) { toast(err.message); fixBtn.disabled = false; }
      return;
    }
    const btn = e.target.closest('[data-add]');
    if (!btn) return;
    const r = results[Number(btn.dataset.add)];
    const mode = btn.dataset.mode;
    btn.disabled = true;
    try {
      const { book } = await api('/api/books', {
        method: 'POST',
        body: { ...r, possession: mode === 'read' ? 'none' : mode,
                reading: mode === 'read' ? 'read' : 'unread' },
      });
      books.push(book);
      // mantém o cache coerente: se o termo voltar, o selo vem do estado
      // atual (refreshSaved), refletindo posse e leitura reais
      r.saved = { id: book.id, possession: book.possession, reading: book.reading };
      renderSearchResults(results);
      render();
      toast(`“${book.title}” adicionado.`);
      enrichTried = false; maybeEnrich();
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
}
async function doSearch() {
  const q = $('#search').value.trim();
  if (q.length < SEARCH_MIN) { clearSearch(); return; }
  const key = searchKey(q);
  if (searchCache.has(key)) {
    // termo repetido: responde do cache, sem nova requisição
    searchSeq++;
    if (searchAbort) searchAbort.abort();
    searchAbort = null;
    searchInFlightQ = null;
    renderSearchResults(searchCache.get(key));
    return;
  }
  if (searchInFlightQ === key) return; // mesma busca já em andamento
  const seq = ++searchSeq;
  if (searchAbort) searchAbort.abort(); // cancela a busca anterior
  searchAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
  searchInFlightQ = key;
  const hint = $('#search-hint');
  hint.hidden = false;
  hint.textContent = 'Buscando edições em português…';
  try {
    const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`,
      searchAbort ? { signal: searchAbort.signal } : {});
    if (seq !== searchSeq) return; // limpou ou continuou digitando no caminho
    if (searchCache.size >= 30) searchCache.delete(searchCache.keys().next().value);
    searchCache.set(key, results);
    renderSearchResults(results);
  } catch (err) {
    if (seq !== searchSeq || err.name === 'AbortError') return;
    hint.textContent = err.message;
    hint.hidden = false;
  } finally {
    if (seq === searchSeq) { searchInFlightQ = null; searchAbort = null; }
  }
}
const onSearchInput = () => {
  clearTimeout(searchTimer);
  if ($('#search').value.trim().length < SEARCH_MIN) { clearSearch(); return; }
  searchTimer = setTimeout(doSearch, SEARCH_DEBOUNCE_MS);
};
$('#search').addEventListener('input', onSearchInput);
$('#search').addEventListener('search', onSearchInput); // "x" nativo do campo
// Enter busca na hora, sem esperar o debounce
$('#search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  clearTimeout(searchTimer);
  doSearch();
});

// ---------- importar por link ----------
$('#link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#link-url').value.trim();
  if (!url) return;
  const btn = $('#link-btn');
  btn.disabled = true;
  btn.textContent = 'Importando…';
  try {
    const { book } = await api('/api/books/import-link', { method: 'POST', body: { url } });
    books.push(book);
    $('#link-url').value = '';
    tab = 'want';
    render();
    toast(`“${book.title}” importado para A comprar.`);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Importar';
  }
});

// ---------- adicionar manualmente ----------
$('#manual-toggle').addEventListener('click', () => {
  const form = $('#manual-form');
  form.hidden = !form.hidden;
  if (!form.hidden) form.querySelector('[name=title]').focus();
});
$('#manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const priceRaw = String(f.get('price') || '').replace(/\./g, '').replace(',', '.');
  const price = priceRaw ? Math.round(parseFloat(priceRaw) * 100) : null;
  try {
    const { book } = await api('/api/books', {
      method: 'POST',
      body: {
        title: f.get('title'), authors: f.get('authors'),
        price_cents: Number.isFinite(price) ? price : null,
        priority: f.get('priority') || null,
        possession: f.get('possession'), reading: f.get('reading'),
      },
    });
    books.push(book);
    e.target.reset();
    e.target.hidden = true;
    $('#manual-error').hidden = true;
    tab = book.possession === 'owned' ? 'owned' : book.reading === 'read' ? 'read' : 'want';
    render();
    toast(`“${book.title}” adicionado.`);
    enrichTried = false; maybeEnrich();
  } catch (err) {
    $('#manual-error').textContent = err.message;
    $('#manual-error').hidden = false;
  }
});

// ---------- sugestões (só ao clicar; comparador em cada uma) ----------
function renderRecommendations() {
  $('#suggestions-intro').textContent = books.length
    ? `Baseado nos ${books.length} livro(s) da sua lista, com peso maior para os que você leu e avaliou bem. Só entram livros com edição em português, e os que você já tem ou já estão na sua lista de desejos ficam de fora.`
    : 'Salve livros que você quer comprar — e principalmente marque os que já leu com nota — para eu recomendar os próximos.';
  const box = $('#rec-list');
  if (recommendations === null) {
    box.innerHTML = '';
    $('#rec-empty').hidden = false;
    return;
  }
  $('#rec-empty').hidden = recommendations.length > 0;
  $('#rec-empty').textContent = 'Nenhuma sugestão nova por enquanto. Toque em Gerar mais recomendações mais tarde.';
  box.innerHTML = recommendations.map((r) => `
    <article class="book" data-rec="${r.id}">
      ${coverHtml(r)}
      <div class="book-main">
        <h3>${esc(r.title)}</h3>
        ${r.authors ? `<p class="meta">${esc(r.authors)}</p>` : ''}
        ${r.reason ? `<p class="reason">“${esc(r.reason)}”</p>` : ''}
        <div class="offers-box">
          <div class="offers-head"><span>Onde comprar</span>
            <button class="btn-link" style="padding:0" data-rec-prices="${r.id}">Atualizar</button></div>
          <div id="rec-offers-${r.id}"><p class="hint" style="margin:6px 0">Comparando preços nas lojas…</p></div>
        </div>
        <div class="book-actions">
          <button class="btn-chip primary" data-rec-add="${r.id}">+ A comprar</button>
          <button class="btn-chip" data-rec-dismiss="${r.id}">Não é pra mim</button>
        </div>
      </div>
    </article>`).join('');
}
$('#generate').addEventListener('click', async () => {
  const btn = $('#generate');
  btn.disabled = true;
  const original = btn.innerHTML;
  btn.textContent = 'Pensando no seu gosto…';
  try {
    recommendations = (await api('/api/recommendations/generate', { method: 'POST' })).recommendations;
    renderRecommendations();
    for (const r of recommendations) {
      const box = $(`#rec-offers-${r.id}`);
      if (box) loadOffers(box, r.title, r.authors);
    }
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.innerHTML = original;
});
$('#rec-list').addEventListener('click', async (e) => {
  const addId = e.target.closest('[data-rec-add]')?.dataset.recAdd;
  const dismissId = e.target.closest('[data-rec-dismiss]')?.dataset.recDismiss;
  const pricesId = e.target.closest('[data-rec-prices]')?.dataset.recPrices;
  if (addId) {
    const r = recommendations.find((x) => x.id === Number(addId));
    try {
      const { book } = await api('/api/books', {
        method: 'POST',
        body: { title: r.title, authors: r.authors, cover_url: r.cover_url,
                description: r.description || '', possession: 'want' },
      });
      books.push(book);
      await api(`/api/recommendations/${r.id}/dismiss`, { method: 'POST' });
      recommendations = recommendations.filter((x) => x.id !== r.id);
      render();
      toast(`“${book.title}” foi para A comprar.`);
      enrichTried = false; maybeEnrich();
    } catch (err) { toast(err.message); }
  }
  if (dismissId) {
    await api(`/api/recommendations/${dismissId}/dismiss`, { method: 'POST' }).catch(() => {});
    recommendations = recommendations.filter((x) => x.id !== Number(dismissId));
    renderRecommendations();
  }
  if (pricesId) {
    const r = recommendations.find((x) => x.id === Number(pricesId));
    loadOffers($(`#rec-offers-${r.id}`), r.title, r.authors);
  }
});


// ---------- comunidade (amizades, estante somente leitura, feed) ----------
let community = { friends: [], pending_received: [], pending_sent: [], privacy: null };
let feedEvents = [];
let cview = 'feed';
let shelf = null; // { person, privacy, counts, books }
let shelfFilter = 'all';

const personAvatar = (person) => avatarHtml(person);

async function loadCommunity() {
  try {
    community = await api('/api/community');
  } catch { /* badge fica como está */ }
  renderPendingBadge();
}
function renderPendingBadge() {
  const n = community.pending_received.length;
  const badge = $('#count-pending');
  badge.textContent = n || '';
  badge.hidden = !n;
}
async function refreshCommunity() {
  await loadCommunity();
  if (tab === 'community' && !shelf) renderCommunity();
  render(); // hero/badge atualizados
}

function setCview(view) {
  cview = view;
  document.querySelectorAll('[data-cview]').forEach((b) =>
    b.classList.toggle('active', b.dataset.cview === view));
  document.querySelectorAll('[data-cpane]').forEach((pane) => {
    pane.hidden = pane.dataset.cpane !== view;
  });
  if (view === 'feed') loadFeed();
}
document.querySelectorAll('[data-cview]').forEach((btn) =>
  btn.addEventListener('click', () => setCview(btn.dataset.cview)));

function relButton(person) {
  if (person.relationship === 'friends') {
    return `<button class="btn-chip primary" data-person-shelf="${person.id}">Ver estante</button>`;
  }
  if (person.relationship === 'pending_sent') {
    return `<span class="chip">Pedido enviado</span>
      <button class="btn-chip" data-person-cancel="${person.id}">Cancelar</button>`;
  }
  if (person.relationship === 'pending_received') {
    return `<button class="btn-chip primary" data-person-accept="${person.id}">Aceitar</button>
      <button class="btn-chip" data-person-reject="${person.id}">Recusar</button>`;
  }
  return `<button class="btn-chip primary" data-person-add="${person.id}">Adicionar</button>`;
}
function personCard(person, sub) {
  return `<div class="person">
    ${personAvatar(person)}
    <div class="person-main">
      <div class="person-name">${esc(person.name)}</div>
      <div class="person-sub">${esc(sub ?? person.email_masked ?? '')}</div>
    </div>
    <div class="person-actions">${relButton(person)}</div>
  </div>`;
}

const PRIVACY_ROWS = [
  ['show_want', 'Lista de desejos (A comprar)', 'Amigos veem o que você quer comprar — ótimo para não repetir presente.'],
  ['show_owned', 'Livros que eu tenho', 'Amigos veem os livros da sua estante.'],
  ['show_reading', 'Lendo agora', 'Amigos veem o que você está lendo no momento.'],
  ['show_read', 'Lidos e avaliações', 'Amigos veem os livros lidos, suas notas e resenhas.'],
];
function renderPrivacy() {
  const p = community.privacy || {};
  $('#privacy-list').innerHTML = PRIVACY_ROWS.map(([key, name, sub]) => `
    <div class="privacy-row">
      <div class="privacy-main">
        <div class="privacy-name">${name}</div>
        <div class="privacy-sub">${sub}</div>
      </div>
      <label class="switch" aria-label="${name}">
        <input type="checkbox" data-privacy="${key}" ${p[key] ? 'checked' : ''}>
        <span class="track"></span>
      </label>
    </div>`).join('');
}
$('#privacy-list').addEventListener('change', async (e) => {
  const key = e.target.dataset.privacy;
  if (!key) return;
  try {
    const { privacy } = await api('/api/community/privacy', {
      method: 'PUT', body: { [key]: e.target.checked },
    });
    community.privacy = privacy;
    toast(e.target.checked ? 'Agora seus amigos veem isso.' : 'Ocultado dos seus amigos.');
  } catch (err) {
    e.target.checked = !e.target.checked;
    toast(err.message);
  }
});

function renderFriends() {
  const pending = community.pending_received;
  $('#pending-box').innerHTML = pending.length ? `
    <h3 class="community-h" style="margin-top:4px">Pedidos de amizade (${pending.length})</h3>
    <div class="book-list">${pending.map((p) =>
      personCard(p, 'quer ver sua estante e mostrar a dele(a)')).join('')}</div>` : '';
  $('#friends-list').innerHTML = community.friends.map((p) => `
    <div class="person">
      ${personAvatar(p)}
      <div class="person-main">
        <div class="person-name">${esc(p.name)}</div>
        <div class="person-sub">${esc(p.email_masked)}</div>
      </div>
      <div class="person-actions">
        <button class="btn-chip primary" data-person-shelf="${p.id}">Ver estante</button>
        <span class="confirm-slot"></span>
        <button class="btn-chip" data-person-unfriend="${p.id}">Desfazer</button>
      </div>
    </div>`).join('');
  $('#friends-empty').hidden = community.friends.length > 0;
  const sent = community.pending_sent;
  $('#sent-box').innerHTML = sent.length ? `
    <h3 class="community-h">Pedidos enviados</h3>
    <div class="book-list">${sent.map((p) => personCard(p, 'aguardando aceite')).join('')}</div>` : '';
}

const FEED_TEXT = {
  added_want: (e) => `colocou <strong>${esc(e.book_title)}</strong> na lista de desejos`,
  started_reading: (e) => `começou a ler <strong>${esc(e.book_title)}</strong>`,
  finished_reading: (e) => `terminou de ler <strong>${esc(e.book_title)}</strong>`,
  rated: (e) => `avaliou <strong>${esc(e.book_title)}</strong>`,
};
function timeAgo(iso) {
  const then = new Date(String(iso).replace(' ', 'T') + (String(iso).endsWith('Z') ? '' : 'Z'));
  const mins = Math.max(0, Math.round((Date.now() - then.getTime()) / 60000));
  if (mins < 1) return 'agora mesmo';
  if (mins < 60) return `há ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `há ${days} dia(s)`;
  return then.toLocaleDateString('pt-BR');
}
async function loadFeed() {
  try {
    feedEvents = (await api('/api/community/feed')).events;
  } catch { feedEvents = []; }
  $('#feed-empty').hidden = feedEvents.length > 0;
  $('#feed-list').innerHTML = feedEvents.map((e) => `
    <div class="feed-item">
      ${coverHtml({ title: e.book_title, authors: e.book_authors, cover_url: e.cover_url })}
      <div class="feed-main">
        <div class="feed-head">${avatarHtml(e, 'avatar-sm')}
        <p class="feed-text"><strong>${esc(e.user_name)}</strong> ${(FEED_TEXT[e.type] || FEED_TEXT.added_want)(e)}</p></div>
        ${e.book_authors ? `<p class="meta">${esc(e.book_authors)}</p>` : ''}
        ${starsHtml(e.rating)}
        <p class="feed-when">${timeAgo(e.created_at)}</p>
      </div>
    </div>`).join('');
}

function renderCommunity() {
  renderPendingBadge();
  renderFriends();
  renderPrivacy();
  setCview(cview);
}

// busca de pessoas (mesma regra: apagar o texto limpa os resultados na hora)
let peopleTimer = null;
let peopleSeq = 0;
function clearPeopleSearch() {
  peopleSeq++; // ignora resposta atrasada de uma busca já limpa
  $('#people-results').innerHTML = '';
  const hint = $('#people-hint');
  hint.textContent = '';
  hint.hidden = true;
}
async function searchPeople() {
  const q = $('#people-q').value.trim();
  const hint = $('#people-hint');
  if (q.length < 2) { clearPeopleSearch(); return; }
  const seq = ++peopleSeq;
  try {
    const { results } = await api(`/api/community/search?q=${encodeURIComponent(q)}`);
    if (seq !== peopleSeq) return;
    hint.textContent = results.length ? '' :
      'Ninguém encontrado. Confira o nome ou use o e-mail exato da conta.';
    hint.hidden = !hint.textContent;
    $('#people-results').innerHTML = results.map((p) => personCard(p)).join('');
  } catch (err) {
    if (seq !== peopleSeq) return;
    hint.textContent = err.message;
    hint.hidden = false;
  }
}
$('#people-form').addEventListener('submit', (e) => { e.preventDefault(); searchPeople(); });
const onPeopleInput = () => {
  clearTimeout(peopleTimer);
  if ($('#people-q').value.trim().length < 2) { clearPeopleSearch(); return; }
  peopleTimer = setTimeout(searchPeople, 350);
};
$('#people-q').addEventListener('input', onPeopleInput);
$('#people-q').addEventListener('search', onPeopleInput); // "x" nativo do campo

// ações sobre pessoas (delegação na seção inteira)
$('#community').addEventListener('click', async (e) => {
  const add = e.target.closest('[data-person-add]');
  const accept = e.target.closest('[data-person-accept]');
  const reject = e.target.closest('[data-person-reject]');
  const cancel = e.target.closest('[data-person-cancel]');
  const unfriend = e.target.closest('[data-person-unfriend]');
  const shelfBtn = e.target.closest('[data-person-shelf]');
  try {
    if (add) {
      add.disabled = true;
      const r = await api('/api/community/friends/request', {
        method: 'POST', body: { user_id: Number(add.dataset.personAdd) },
      });
      toast(r.status === 'friends' ? 'Vocês já são amigos!' : 'Pedido de amizade enviado.');
      await refreshCommunity();
      searchPeople();
    } else if (accept) {
      await api(`/api/community/friends/${accept.dataset.personAccept}/accept`, { method: 'POST' });
      toast('Amizade aceita! Agora vocês veem a estante um do outro.');
      await refreshCommunity();
      searchPeople();
    } else if (reject) {
      await api(`/api/community/friends/${reject.dataset.personReject}/reject`, { method: 'POST' });
      toast('Pedido recusado.');
      await refreshCommunity();
      searchPeople();
    } else if (cancel) {
      await api(`/api/community/friends/${cancel.dataset.personCancel}`, { method: 'DELETE' });
      toast('Pedido cancelado.');
      await refreshCommunity();
      searchPeople();
    } else if (unfriend) {
      const card = unfriend.closest('.person');
      const slot = card.querySelector('.confirm-slot');
      slot.innerHTML = `<span class="confirm-remove">Desfazer amizade?
        <button class="btn-chip danger" data-unfriend-yes="${unfriend.dataset.personUnfriend}">Sim</button>
        <button class="btn-chip" data-unfriend-no>Cancelar</button></span>`;
      unfriend.hidden = true;
    } else if (e.target.closest('[data-unfriend-yes]')) {
      const id = e.target.closest('[data-unfriend-yes]').dataset.unfriendYes;
      await api(`/api/community/friends/${id}`, { method: 'DELETE' });
      toast('Amizade desfeita.');
      await refreshCommunity();
    } else if (e.target.closest('[data-unfriend-no]')) {
      renderFriends();
    } else if (shelfBtn) {
      await openShelf(Number(shelfBtn.dataset.personShelf));
    }
  } catch (err) {
    toast(err.message);
    if (add) add.disabled = false;
  }
});

// ----- estante do amigo (somente leitura) -----
async function openShelf(friendId) {
  try {
    shelf = await api(`/api/community/friends/${friendId}/shelf`);
  } catch (err) {
    toast(err.message);
    return;
  }
  shelfFilter = 'all';
  $('#community-main').hidden = true;
  $('#friend-shelf').hidden = false;
  renderShelf();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#shelf-back').addEventListener('click', () => {
  shelf = null;
  $('#friend-shelf').hidden = true;
  $('#community-main').hidden = false;
  renderCommunity();
});
const SHELF_FILTERS = [
  ['all', 'Todos'],
  ['want', 'A comprar'],
  ['owned', 'Tenho'],
  ['reading', 'Lendo'],
  ['read', 'Lidos'],
];
function shelfChips(b) {
  const chips = [];
  if (b.possession === 'want') chips.push('<span class="chip">A comprar</span>');
  if (b.possession === 'owned') chips.push('<span class="chip">Tenho</span>');
  if (b.reading === 'reading') chips.push('<span class="chip reading">Lendo</span>');
  if (b.reading === 'read') chips.push('<span class="chip read">Lido</span>');
  if (b.priority === 'high') chips.push('<span class="chip priority-high">★ quer muito</span>');
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}
function renderShelf() {
  if (!shelf) return;
  const { person, privacy, counts: c, books: shelfBooks } = shelf;
  $('#shelf-title').innerHTML = `${avatarHtml(person)}<span>Estante de ${esc(person.name)}</span>`;
  const parts = [];
  if (c.want != null) parts.push(`${c.want} a comprar`);
  if (c.owned != null) parts.push(`${c.owned} que tem`);
  if (c.reading != null) parts.push(`${c.reading} lendo`);
  if (c.read != null) parts.push(`${c.read} lido(s)`);
  const hidden = PRIVACY_ROWS.filter(([key]) => !privacy[key]).length;
  $('#shelf-sub').textContent = (parts.join(' · ') || 'Nada visível por aqui.') +
    ' · somente leitura' + (hidden ? ` · ${hidden} parte(s) oculta(s) pela privacidade` : '');
  const available = SHELF_FILTERS.filter(([value]) =>
    value === 'all' || c[value] != null);
  $('#shelf-filters').innerHTML = available.map(([value, label]) =>
    `<button class="filter-pill ${shelfFilter === value ? 'active' : ''}" data-sfilter="${value}">
      ${label}${value !== 'all' ? ` (${c[value]})` : ''}</button>`).join('');
  $('#shelf-filters').querySelectorAll('[data-sfilter]').forEach((btn) =>
    btn.addEventListener('click', () => { shelfFilter = btn.dataset.sfilter; renderShelf(); }));
  const inShelfFilter = (b) =>
    shelfFilter === 'all' ? true :
    shelfFilter === 'want' ? b.possession === 'want' :
    shelfFilter === 'owned' ? b.possession === 'owned' :
    shelfFilter === 'reading' ? b.reading === 'reading' :
    b.reading === 'read';
  const list = sortBooks(shelfBooks.filter(inShelfFilter));
  $('#shelf-empty').hidden = list.length > 0;
  $('#shelf-list').innerHTML = list.map((b) => `
    <article class="book readonly" data-shelf-book="${b.id}" tabindex="0" role="button"
      aria-label="Ver ${esc(b.title)}">
      ${coverHtml(b)}
      <div class="book-main">
        <h3>${esc(b.title)}</h3>
        <p class="meta">${esc(metaLine(b) || 'Autor desconhecido')}</p>
        ${shelfChips(b)}
        ${b.possession === 'want' && b.price_cents != null
          ? `<div class="price-line"><span class="price">${brl(b.price_cents)}</span>
             ${b.store_name ? `<span class="store">${esc(b.store_name)}</span>` : ''}</div>` : ''}
        ${starsHtml(b.rating)}
        ${b.reading === 'reading' && b.current_page && b.pages
          ? `<p class="meta">pág. ${b.current_page} de ${b.pages}</p>` : ''}
        ${b.review ? `<p class="reason">“${esc(b.review)}”</p>` : ''}
      </div>
    </article>`).join('');
}
$('#shelf-list').addEventListener('click', (e) => {
  const card = e.target.closest('[data-shelf-book]');
  if (!card || !shelf) return;
  const book = shelf.books.find((b) => b.id === Number(card.dataset.shelfBook));
  if (book) openFriendDetail(book, shelf.person.name);
});
function openFriendDetail(book, friendName) {
  $('#detail-body').innerHTML = `
    <div class="detail-head">
      ${coverHtml(book)}
      <div>
        <h2>${esc(book.title)}</h2>
        ${metaLine(book) ? `<p class="meta">${esc(metaLine(book))}</p>` : ''}
        ${shelfChips(book)}
        ${book.possession === 'want' && book.price_cents != null
          ? `<div class="price-line"><span class="price">${brl(book.price_cents)}</span>
             ${book.store_name ? `<span class="store">${esc(book.store_name)}</span>` : ''}</div>` : ''}
        ${starsHtml(book.rating)}
      </div>
    </div>
    ${book.description
      ? `<p class="synopsis">${esc(book.description)}</p>`
      : '<p class="synopsis hint">Sem descrição salva para este livro.</p>'}
    ${book.review ? `<div class="detail-section">
      <h3>Avaliação de ${esc(friendName)}</h3>
      <p class="synopsis">“${esc(book.review)}”</p>
    </div>` : ''}
    <div class="detail-actions">
      <button id="fd-close" class="btn-chip">Fechar</button>
      <span class="hint">Estante de ${esc(friendName)} — somente leitura.</span>
    </div>`;
  const dialog = $('#detail');
  if (!dialog.open) dialog.showModal();
  $('#fd-close').addEventListener('click', () => dialog.close());
}

// ---------- início ----------
api('/api/me').then(async ({ user: u }) => { user = u; await enterApp(); })
  .catch(() => { $('#auth').hidden = false; });
