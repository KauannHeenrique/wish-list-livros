'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { createDb } = require('./db');

// ---------- configuração ----------
// Nome do site (trocar aqui e em public/config.js).
const SITE_NAME = 'Meu Acervo Virtual';
const PORT = Number(process.env.PORT || 3000);
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const SESSION_DAYS = 30;

// Com DATABASE_URL (Postgres/Neon) os dados não resetam em deploy;
// sem ela, SQLite local para desenvolvimento/testes. Ver src/db.js.
const db = createDb();
const dbReady = db.init();

// ---------- senhas e sessões ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [, salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)',
    [sha256(token), userId, expires]);
  res.setHeader('Set-Cookie',
    `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` +
    (COOKIE_SECURE ? '; Secure' : ''));
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
// Foto de perfil: guardada no banco como data URL pequena (o cliente
// redimensiona para ~256px JPEG antes de enviar) e servida por rota
// própria, para as listas da Comunidade não carregarem a imagem embutida.
const avatarUrl = (u) => (u && u.photo_version
  ? `/api/users/${u.id}/photo?v=${encodeURIComponent(u.photo_version)}` : null);
const meOut = (u) => ({ id: u.id, name: u.name, email: u.email, avatar_url: avatarUrl(u) });

async function requireAuth(req, res, next) {
  try {
    const token = parseCookies(req).session;
    if (!token) return res.status(401).json({ error: 'Faça login para continuar.' });
    const row = await db.get(
      `SELECT u.id, u.name, u.email, u.photo_version FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      [sha256(token), new Date().toISOString()]);
    if (!row) return res.status(401).json({ error: 'Sessão expirada. Faça login de novo.' });
    req.user = meOut(row);
    next();
  } catch (e) { next(e); }
}
// Express 4 não captura erro de handler async sozinho.
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => req.path === '/api/books/import' ? next() : express.json({ limit: '256kb' })(req, res, next));
app.use(express.static(path.join(__dirname, '..', 'public')));

const clean = (v, max = 500) => String(v ?? '').trim().slice(0, max);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// ---------- autenticação ----------
app.post('/api/register', h(async (req, res) => {
  const name = clean(req.body.name, 80);
  const email = clean(req.body.email, 160).toLowerCase();
  const password = String(req.body.password || '');
  if (!validEmail(email)) return res.status(400).json({ error: 'E-mail inválido.' });
  if (password.length < 8) return res.status(400).json({ error: 'A senha precisa de pelo menos 8 caracteres.' });
  try {
    const info = await db.run('INSERT INTO users (name, email, password_hash) VALUES (?,?,?)',
      [name, email, hashPassword(password)]);
    await createSession(res, Number(info.lastInsertRowid));
    res.status(201).json({ user: { id: Number(info.lastInsertRowid), name, email, avatar_url: null } });
  } catch (e) {
    if (e.code === '23505' || /UNIQUE|duplicate key/i.test(String(e.message))) return res.status(409).json({ error: 'Já existe uma conta com esse e-mail.' });
    throw e;
  }
}));

app.post('/api/login', h(async (req, res) => {
  const email = clean(req.body.email, 160).toLowerCase();
  const password = String(req.body.password || '');
  const user = await db.get('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
  }
  await createSession(res, user.id);
  res.json({ user: meOut(user) });
}));

app.post('/api/logout', h(async (req, res) => {
  const token = parseCookies(req).session;
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.setHeader('Set-Cookie', 'session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
}));

app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user }));

// ---------- foto de perfil ----------
const PHOTO_MAX_BYTES = 180 * 1024; // o cliente comprime bem abaixo disso
const PHOTO_TYPES = {
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString() === 'RIFF' &&
    b.subarray(8, 12).toString() === 'WEBP',
};
function parsePhotoDataUrl(value) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(value || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > PHOTO_MAX_BYTES || !PHOTO_TYPES[m[1]](buf)) return null;
  return { type: m[1], buf, dataUrl: `data:${m[1]};base64,${buf.toString('base64')}` };
}

app.put('/api/me/photo', requireAuth, h(async (req, res) => {
  if (req.body.photo == null) { // remover
    await db.run('UPDATE users SET photo = NULL, photo_version = NULL WHERE id = ?', [req.user.id]);
    return res.json({ user: { ...req.user, avatar_url: null } });
  }
  const photo = parsePhotoDataUrl(req.body.photo);
  if (!photo) {
    return res.status(400).json({
      error: 'Foto inválida ou grande demais. Use uma imagem JPG, PNG ou WebP.',
    });
  }
  const version = sha256(photo.buf).slice(0, 16);
  await db.run('UPDATE users SET photo = ?, photo_version = ? WHERE id = ?',
    [photo.dataUrl, version, req.user.id]);
  res.json({ user: { ...req.user, avatar_url: avatarUrl({ id: req.user.id, photo_version: version }) } });
}));
app.delete('/api/me/photo', requireAuth, h(async (req, res) => {
  await db.run('UPDATE users SET photo = NULL, photo_version = NULL WHERE id = ?', [req.user.id]);
  res.json({ user: { ...req.user, avatar_url: null } });
}));

// Qualquer pessoa logada pode ver a foto de perfil (é o avatar exibido na
// Comunidade: busca, pedidos, amigos, feed e estante).
app.get('/api/users/:id/photo', requireAuth, h(async (req, res) => {
  const row = await db.get('SELECT photo FROM users WHERE id = ?', [Number(req.params.id)]);
  const photo = row && parsePhotoDataUrl(row.photo);
  if (!photo) return res.status(404).json({ error: 'Sem foto de perfil.' });
  res.setHeader('Content-Type', photo.type);
  res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
  res.send(photo.buf);
}));

// ---------- livros ----------
const bookOut = (b) => ({ ...b, subjects: JSON.parse(b.subjects || '[]') });

// Atividade para o feed dos amigos (só eventos novos; importação em lote
// não gera eventos para não inundar o feed). Falha aqui nunca quebra a ação.
async function logActivity(userId, type, book, rating = null) {
  try {
    await db.run(
      `INSERT INTO activity_events (user_id, type, book_id, book_title, book_authors, cover_url, rating)
       VALUES (?,?,?,?,?,?,?)`,
      [userId, type, book.id ?? null, book.title || '', book.authors || '',
        book.cover_url || null, rating ?? book.rating ?? null]);
  } catch { /* feed é acessório */ }
}

app.get('/api/books', requireAuth, h(async (req, res) => {
  const rows = await db.all('SELECT * FROM books WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ books: rows.map(bookOut) });
}));

app.post('/api/books', requireAuth, h(async (req, res) => {
  const title = clean(req.body.title, 300);
  if (!title) return res.status(400).json({ error: 'Informe o título do livro.' });
  const possession = ['want', 'owned', 'none'].includes(req.body.possession) ? req.body.possession : 'want';
  const reading = ['unread', 'reading', 'read'].includes(req.body.reading) ? req.body.reading : 'unread';
  const price = Number.isInteger(req.body.price_cents) ? req.body.price_cents : null;
  const dup = await db.get('SELECT id FROM books WHERE user_id = ? AND lower(title) = lower(?)',
    [req.user.id, title]);
  if (dup) return res.status(409).json({ error: 'Esse livro já está na sua lista.', id: dup.id });
  const priority = ['high', 'medium', 'low'].includes(req.body.priority) ? req.body.priority : null;
  const rating = Number.isInteger(req.body.rating) && req.body.rating >= 1 && req.body.rating <= 5 ? req.body.rating : null;
  const info = await db.run(
    `INSERT INTO books (user_id, title, authors, price_cents, cover_url, description,
       possession, reading, rating, review, store_url, subjects, pages, year, priority, current_page, store_name)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    req.user.id, title, clean(req.body.authors, 300), price,
    clean(req.body.cover_url, 1000) || null, clean(req.body.description, 4000),
    possession, reading, rating, clean(req.body.review, 4000),
    clean(req.body.store_url, 1000) || null,
    JSON.stringify(Array.isArray(req.body.subjects) ? req.body.subjects.slice(0, 10) : []),
    Number.isInteger(req.body.pages) ? req.body.pages : null,
    Number.isInteger(req.body.year) ? req.body.year : null,
    priority,
    Number.isInteger(req.body.current_page) ? req.body.current_page : null,
    clean(req.body.store_name, 120) || null]);
  const book = await db.get('SELECT * FROM books WHERE id = ?', [Number(info.lastInsertRowid)]);
  if (book.possession === 'want') await logActivity(req.user.id, 'added_want', book);
  if (book.reading === 'reading') await logActivity(req.user.id, 'started_reading', book);
  if (book.reading === 'read') await logActivity(req.user.id, 'finished_reading', book);
  res.status(201).json({ book: bookOut(book) });
}));

// ---------- importar livros (JSON exportado) ----------
// Aceita { books: [...] } ou uma lista direta. Insere sem duplicar
// (título+autor, sem diferenciar maiúsculas/acentos), preservando
// posse, leitura, nota, resenha, preço, sinopse e link.
app.post('/api/books/import', requireAuth, express.json({ limit: '5mb' }), h(async (req, res) => {
  const list = Array.isArray(req.body) ? req.body : req.body?.books;
  if (!Array.isArray(list)) {
    return res.status(400).json({ error: 'Arquivo inválido: esperado um JSON com a lista de livros.' });
  }
  if (list.length > 2000) return res.status(400).json({ error: 'Arquivo muito grande (máx. 2000 livros).' });
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  const existing = new Set(
    (await db.all('SELECT title, authors FROM books WHERE user_id = ?', [req.user.id]))
      .map((b) => `${norm(b.title)}|${norm(b.authors)}`));
  const insertSql =
    `INSERT INTO books (user_id, title, authors, price_cents, cover_url, description,
       possession, reading, rating, review, store_url, subjects, pages, year, priority, store_name)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  let imported = 0; let skipped = 0;
  await db.transaction(async (tx) => {
    for (const raw of list) {
      const title = clean(raw?.title, 300);
      const authors = clean(raw?.authors, 300);
      if (!title || existing.has(`${norm(title)}|${norm(authors)}`)) { skipped++; continue; }
      const possession = ['want', 'owned', 'none'].includes(raw.possession) ? raw.possession : 'want';
      const readingRaw = raw.readingState ?? raw.reading;
      const reading = ['unread', 'reading', 'read'].includes(readingRaw) ? readingRaw : 'unread';
      const rating = Number.isInteger(raw.rating) && raw.rating >= 1 && raw.rating <= 5 ? raw.rating : null;
      const price = Number.isInteger(raw.priceCents) ? raw.priceCents
        : (Number.isInteger(raw.price_cents) ? raw.price_cents : null);
      const cover = clean(raw.coverUrl ?? raw.cover_url, 1000);
      await tx.run(insertSql, [req.user.id, title, authors, price,
        cover.startsWith('http') ? cover : null,
        clean(raw.description, 4000), possession, reading, rating,
        clean(raw.review, 4000), clean(raw.storeUrl ?? raw.store_url, 1000) || null,
        JSON.stringify(Array.isArray(raw.subjects) ? raw.subjects.slice(0, 10) : []),
        Number.isInteger(raw.pages) ? raw.pages : null,
        Number.isInteger(raw.year) ? raw.year : null,
        ['high', 'medium', 'low'].includes(raw.priority) ? raw.priority : null,
        clean(raw.storeName ?? raw.store_name, 120) || null]);
      existing.add(`${norm(title)}|${norm(authors)}`);
      imported++;
    }
  });
  res.json({ imported, skipped, total: list.length });
}));

app.patch('/api/books/:id', requireAuth, h(async (req, res) => {
  const book = await db.get('SELECT * FROM books WHERE id = ? AND user_id = ?',
    [Number(req.params.id), req.user.id]);
  if (!book) return res.status(404).json({ error: 'Livro não encontrado.' });
  const fields = {};
  if (['want', 'owned', 'none'].includes(req.body.possession)) fields.possession = req.body.possession;
  if (['unread', 'reading', 'read'].includes(req.body.reading)) fields.reading = req.body.reading;
  if (req.body.rating === null || (Number.isInteger(req.body.rating) && req.body.rating >= 1 && req.body.rating <= 5)) {
    fields.rating = req.body.rating;
  }
  if (typeof req.body.review === 'string') fields.review = clean(req.body.review, 4000);
  if (typeof req.body.description === 'string') fields.description = clean(req.body.description, 4000);
  if (Number.isInteger(req.body.price_cents) || req.body.price_cents === null) fields.price_cents = req.body.price_cents;
  if (req.body.priority === null || ['high', 'medium', 'low'].includes(req.body.priority)) fields.priority = req.body.priority;
  if (Number.isInteger(req.body.current_page) || req.body.current_page === null) fields.current_page = req.body.current_page;
  if (typeof req.body.title === 'string' && clean(req.body.title, 300)) fields.title = clean(req.body.title, 300);
  if (typeof req.body.authors === 'string') fields.authors = clean(req.body.authors, 300);
  const keys = Object.keys(fields);
  if (keys.length) {
    await db.run(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
      [...keys.map((k) => fields[k]), book.id]);
  }
  const updated = await db.get('SELECT * FROM books WHERE id = ?', [book.id]);
  if (fields.possession === 'want' && book.possession !== 'want') {
    await logActivity(req.user.id, 'added_want', updated);
  }
  if (fields.reading === 'reading' && book.reading !== 'reading') {
    await logActivity(req.user.id, 'started_reading', updated);
  } else if (fields.reading === 'read' && book.reading !== 'read') {
    await logActivity(req.user.id, 'finished_reading', updated);
  } else if (updated.reading === 'read' && fields.rating != null && fields.rating !== book.rating) {
    await logActivity(req.user.id, 'rated', updated);
  }
  res.json({ book: bookOut(updated) });
}));

app.delete('/api/books/:id', requireAuth, h(async (req, res) => {
  const info = await db.run('DELETE FROM books WHERE id = ? AND user_id = ?',
    [Number(req.params.id), req.user.id]);
  if (!info.changes) return res.status(404).json({ error: 'Livro não encontrado.' });
  res.json({ ok: true });
}));

// ---------- busca de livros (só português) ----------
// Fonte principal: catálogos VTEX das livrarias brasileiras, filtrando
// Idioma=Português — é a edição brasileira de verdade, com capa e preço.
// Google Books/Open Library são só reserva e com filtro estrito: o
// parâmetro de idioma deles NÃO basta (o Open Library devolve o título
// original da obra quando existe alguma edição em português, e o Google
// Books sem chave estoura a cota e caía nesse caminho). Nunca inventa dados.
const normSearch = (s) => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const SEARCH_STOP = new Set(['a', 'o', 'as', 'os', 'um', 'uma', 'de', 'da', 'do', 'das', 'dos',
  'e', 'em', 'no', 'na', 'the', 'of', 'and', 'an']);
const searchTokens = (q) => [...new Set(normSearch(q).split(' ')
  .filter((w) => (w.length > 2 || /^\d+$/.test(w)) && !SEARCH_STOP.has(w)))];
const specValue = (p, names) => {
  for (const name of names) {
    const v = Array.isArray(p[name]) ? p[name][0] : p[name];
    if (v != null && String(v).trim() && String(v).trim().toLowerCase() !== 'null') return String(v).trim();
  }
  return '';
};
const titleCasePt = (s) => {
  const small = new Set(['a', 'o', 'as', 'os', 'um', 'uma', 'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'no', 'na', 'ao', 'à']);
  return String(s || '').toLowerCase().split(/\s+/).map((w, i) => {
    if (!w) return w;
    if (i > 0 && small.has(w)) return w;
    return w.split('-').map((part) => part
      ? part[0].toUpperCase() + part.slice(1) : part).join('-');
  }).join(' ');
};
const formatCatalogTitle = (title) => {
  const raw = clean(title, 300);
  const letters = raw.replace(/[^A-Za-zÀ-ÿ]/g, '');
  const upper = letters.replace(/[^A-ZÀ-Þ]/g, '').length;
  return letters && upper / letters.length > 0.7 ? titleCasePt(raw) : raw;
};
const formatCatalogAuthors = (authors) => String(authors || '').split('|')
  .map((a) => a.trim()).filter(Boolean).map((a) => {
    // Catálogo usa "SOBRENOME, Nome" ou tudo em maiúsculas.
    const ordered = a.includes(',')
      ? `${a.split(',').slice(1).join(',').trim()} ${a.split(',')[0].trim()}` : a;
    return titleCasePt(ordered.replace(/([A-Za-zÀ-ÿ])\.(?=[A-Za-zÀ-ÿ]\.)/g, '$1. '))
      .replace(/\b([A-Za-zÀ-ÿ])\b(?!\.)/g, '$1.');
  }).join(', ');

async function vtexSearchCatalog(host, storeName, q) {
  const url = `https://${host}/api/catalog_system/pub/products/search?ft=` +
    `${encodeURIComponent(q)}&_from=0&_to=49`;
  const r = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { accept: 'application/json' } });
  if (!r.ok) return [];
  const products = await r.json();
  if (!Array.isArray(products)) return [];
  const tokens = searchTokens(q);
  const phrase = normSearch(q);
  return products.flatMap((p, index) => {
    // Só edição em português confirmada pelo catálogo (importado fica fora).
    if (!/portug/.test(normSearch(specValue(p, ['Idioma'])))) return [];
    const categories = Array.isArray(p.categories) ? p.categories : [];
    if (categories.length && !categories.some((c) => normSearch(c).includes('livros'))) return [];
    const rawAuthors = specValue(p, ['Autor']);
    const title = formatCatalogTitle(p.productName);
    if (!title || !rawAuthors) return [];
    const authors = formatCatalogAuthors(rawAuthors);
    const hayTitle = normSearch(title);
    const hay = `${hayTitle} ${normSearch(authors)}`;
    const matched = tokens.filter((t) => hay.includes(t)).length;
    const coverage = tokens.length ? matched / tokens.length : 0;
    // VTEX é generoso demais (traz livro sem relação no fim da lista):
    // exige os termos da busca no título/autor.
    if (tokens.length && coverage < (tokens.length <= 2 ? 1 : 0.6)) return [];
    const item = p.items?.[0];
    const offer = item?.sellers?.[0]?.commertialOffer;
    const description = String(p.description || specValue(p, ['sinopse']) || '')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
    const score = coverage * 10
      + (hayTitle === phrase ? 6 : hayTitle.startsWith(phrase) ? 4 : hayTitle.includes(phrase) ? 3 : 0)
      + tokens.filter((t) => hayTitle.includes(t)).length
      + (storeName === 'Livrarias Curitiba' ? 0.5 : 0)
      - index / 1000;
    return [{
      title,
      authors,
      description,
      cover_url: item?.images?.[0]?.imageUrl || null,
      subjects: [...new Set(categories.map((c) => c.split('/').filter(Boolean).pop()).filter(Boolean))].slice(0, 5),
      price_cents: offer?.Price > 0 ? Math.round(offer.Price * 100) : null,
      store_url: p.link || null,
      pages: Number(specValue(p, ['Páginas', 'Paginas', 'Número de Páginas', 'Número de páginas'])) || null,
      year: Number(specValue(p, ['Ano', 'Ano da Edição'])) || null,
      store_name: storeName,
      language: 'pt-BR',
      _score: score,
    }];
  });
}

async function searchBooksPt(q) {
  const catalogs = await Promise.allSettled([
    vtexSearchCatalog('www.livrariascuritiba.com.br', 'Livrarias Curitiba', q),
    vtexSearchCatalog('www.martinsfontespaulista.com.br', 'Martins Fontes', q),
  ]);
  const fromCatalogs = catalogs.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  if (fromCatalogs.length) {
    // Mesma edição nas duas lojas: fica a mais relevante/barata.
    const byEdition = new Map();
    for (const book of fromCatalogs) {
      const key = `${normSearch(book.title)}|${normSearch(book.authors).split(' ').pop()}`;
      const prev = byEdition.get(key);
      if (!prev || book._score > prev._score ||
          (book._score === prev._score && (book.price_cents ?? Infinity) < (prev.price_cents ?? Infinity))) {
        byEdition.set(key, book);
      }
    }
    return [...byEdition.values()]
      .sort((a, b) => b._score - a._score || (a.price_cents ?? Infinity) - (b.price_cents ?? Infinity))
      .slice(0, 20)
      .map(({ _score, ...book }) => book);
  }
  // Reserva 1: Google Books, só com idioma português EXPLÍCITO nos
  // metadados (sem idioma declarado não entra — era outra porta pra inglês).
  const key = process.env.GOOGLE_BOOKS_API_KEY ? `&key=${process.env.GOOGLE_BOOKS_API_KEY}` : '';
  try {
    const r = await fetch('https://www.googleapis.com/books/v1/volumes?q=' +
      `${encodeURIComponent(q)}&langRestrict=pt&maxResults=20&printType=books${key}`,
      { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Google Books ${r.status}`);
    const data = await r.json();
    const results = (data.items || [])
      .filter((it) => String(it.volumeInfo.language || '').toLowerCase().startsWith('pt'))
      .map((it) => {
        const v = it.volumeInfo;
        return {
          title: v.title || '',
          authors: (v.authors || []).join(', '),
          description: v.description || '',
          cover_url: (v.imageLinks?.thumbnail || '').replace('http://', 'https://') || null,
          subjects: v.categories || [],
          price_cents: it.saleInfo?.listPrice?.currencyCode === 'BRL'
            ? Math.round(it.saleInfo.listPrice.amount * 100) : null,
          store_url: it.saleInfo?.buyLink || v.infoLink || null,
          pages: v.pageCount || null,
          year: v.publishedDate ? Number(String(v.publishedDate).slice(0, 4)) || null : null,
          store_name: 'Google Books',
          language: 'pt-BR',
        };
      })
      .filter((b) => b.title && b.authors);
    if (results.length) return results;
  } catch { /* tenta o Open Library abaixo */ }
  // Reserva 2: Open Library, só obras cuja ÚNICA língua é português.
  // Com language=por ele devolve a obra (título original em inglês) se
  // existir qualquer edição traduzida — era a origem dos resultados em inglês.
  const r = await fetch('https://openlibrary.org/search.json?q=' +
    `${encodeURIComponent(q)}&language=por&limit=20&fields=title,author_name,cover_i,subject,number_of_pages_median,first_publish_year,language`,
    { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Open Library ${r.status}`);
  const data = await r.json();
  return (data.docs || [])
    .filter((d) => Array.isArray(d.language) && d.language.length === 1 && d.language[0] === 'por')
    .map((d) => ({
      title: String(d.title || '').replace(/[^\p{L}\p{N}\s:;,.!?()'’\-–—]/gu, '').replace(/\s+/g, ' ').trim(),
      authors: (d.author_name || []).join(', '),
      description: '',
      cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
      subjects: (d.subject || []).slice(0, 5),
      price_cents: null,
      store_url: null,
      pages: d.number_of_pages_median || null,
      year: d.first_publish_year || null,
      store_name: null,
      language: 'pt-BR',
    }))
    .filter((b) => b.title && b.authors);
}

app.get('/api/search', requireAuth, h(async (req, res) => {
  const q = clean(req.query.q, 200);
  if (!q) return res.json({ results: [] });
  try {
    const found = await searchBooksPt(q);
    const mine = await db.all('SELECT id, title, authors, possession, reading FROM books WHERE user_id = ?', [req.user.id]);
    // Posse e leitura são independentes: saved carrega os dois campos como
    // estão no banco (lido sem ter = possession none/want + reading read) e
    // quem decide o selo é o cliente — "já tem" só com possession owned.
    // O casamento exige título E sobrenome do autor: título igual de outro
    // autor não é o livro da pessoa.
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const surname = (s) => norm(String(s || '').split(',')[0]).split(' ').filter(Boolean).pop() || '';
    const results = found.map((r) => {
      const saved = mine.find((b) => norm(b.title) === norm(r.title) &&
        (!surname(b.authors) || !surname(r.authors) || surname(b.authors) === surname(r.authors)));
      return { ...r, saved: saved
        ? { id: saved.id, possession: saved.possession, reading: saved.reading } : null };
    });
    res.json({ results });
  } catch {
    res.status(502).json({ error: 'A busca de livros está indisponível agora. Tente de novo em instantes.' });
  }
}));

// ---------- comparador de preços ----------
const STORES = [
  { name: 'Amazon', search: (q) => `https://www.amazon.com.br/s?k=${encodeURIComponent(q)}` },
  { name: 'Livrarias Curitiba', search: (q) => `https://www.livrariascuritiba.com.br/busca?termo=${encodeURIComponent(q)}` },
  { name: 'Mercado Livre', search: (q) => `https://lista.mercadolivre.com.br/${encodeURIComponent(q.replace(/\s+/g, '-'))}` },
  { name: 'Magazine Luiza', search: (q) => `https://www.magazineluiza.com.br/busca/${encodeURIComponent(q)}/` },
  { name: 'Estante Virtual', search: (q) => `https://www.estantevirtual.com.br/busca?q=${encodeURIComponent(q)}` },
  { name: 'Americanas', search: (q) => `https://www.americanas.com.br/busca/${encodeURIComponent(q)}` },
  { name: 'Martins Fontes', search: (q) => `https://www.martinsfontespaulista.com.br/busca?termo=${encodeURIComponent(q)}` },
];

app.get('/api/prices', requireAuth, h(async (req, res) => {
  const title = clean(req.query.title, 300);
  const authors = clean(req.query.authors, 200);
  if (!title) return res.status(400).json({ error: 'Informe o título.' });
  const q = authors ? `${title} ${authors.split(',')[0]}` : title;
  const offers = STORES.map((s) => ({ store: s.name, url: s.search(q), price_cents: null }));
  try {
    const mf = await vtexLookup('www.martinsfontespaulista.com.br', title, authors).catch(() => null);
    if (mf?.price_cents) {
      const row = offers.find((o) => o.store === 'Martins Fontes');
      row.price_cents = mf.price_cents;
      if (mf.store_url) row.url = mf.store_url;
    }
    const lc = await vtexLookup('www.livrariascuritiba.com.br', title, authors).catch(() => null);
    if (lc?.price_cents) {
      const row = offers.find((o) => o.store === 'Livrarias Curitiba');
      row.price_cents = lc.price_cents;
      if (lc.store_url) row.url = lc.store_url;
    }
  } catch { /* loja indisponível: fica só o link de busca */ }
  const priced = offers.filter((o) => o.price_cents != null);
  const cheapest = priced.length ? priced.reduce((a, b) => (a.price_cents <= b.price_cents ? a : b)).store : null;
  res.json({ offers, cheapest });
}));

// ---------- recomendações (só ao clicar em gerar) ----------
// Regra: somente edições em português brasileiro. Nenhuma sugestão é
// exibida sem edição brasileira confirmada nos catálogos das livrarias
// (Livrarias Curitiba / Martins Fontes, VTEX): o título exibido é o da
// edição brasileira e o motivo é sempre em pt-BR. Sugestão sem edição
// pt-BR confirmada é descartada — nunca mostrar título em inglês.
const normRec = (s) => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const surname = (authors) => {
  const raw = String(authors || '').trim();
  // Catálogos usam "SOBRENOME, Nome"; o resto usa "Nome Sobrenome".
  if (raw.includes(',')) return normRec(raw.split(',')[0].trim().split(/\s+/).pop() || '');
  const parts = raw.split(/\s+/);
  return normRec(parts[parts.length - 1] || '');
};
const reasonPt = (reason, authors) => {
  const r = clean(reason, 500);
  // Motivo em inglês (IA fora do combinado) vira um motivo genérico em pt-BR.
  if (!r || /\b(because|you|your|readers|fans of|if you|similar to|based on)\b/i.test(r)) {
    return authors
      ? `Sugerido pelo seu gosto por livros de ${String(authors).split(',')[0].trim()}.`
      : 'Sugerido com base nos livros da sua lista.';
  }
  return r;
};

async function brEdition(title, authors) {
  // Confirma a edição brasileira nos catálogos VTEX e devolve os dados dela.
  for (const host of ['www.livrariascuritiba.com.br', 'www.martinsfontespaulista.com.br']) {
    let found = null;
    try { found = await vtexLookup(host, title, authors); } catch { /* tenta a próxima loja */ }
    if (!found?.product_name) continue;
    // Catálogo brasileiro também vende importado: só vale Idioma português.
    if (!/portug/.test(normRec(found.language))) continue;
    const sn = surname(authors);
    const prodSn = surname(found.authors);
    // Com autor dos dois lados, exige o mesmo sobrenome (evita homônimo).
    if (sn && prodSn && sn !== prodSn) continue;
    return found;
  }
  return null;
}

async function localizeRecommendation(g) {
  // 1) O título já é o da edição brasileira?
  let found = await brEdition(g.title, g.authors);
  if (!found) {
    // "The Hobbit" -> tenta "O Hobbit"/"Hobbit" no catálogo brasileiro.
    const bare = String(g.title).replace(/^(the|a|an)\s+/i, '');
    for (const variant of [`O ${bare}`, `A ${bare}`, bare]) {
      if (normRec(variant) === normRec(g.title)) continue;
      found = await brEdition(variant, g.authors);
      if (found) break;
    }
  }
  // 2) Título em inglês: procura a edição em português (Google Books/
  //    Open Library filtrados) do mesmo autor e confirma na livraria.
  if (!found) {
    let results = [];
    try {
      results = await searchBooksPt(g.authors ? `${g.title} ${g.authors.split(',')[0]}` : g.title);
    } catch { /* sem fonte: descarta */ }
    const sn = surname(g.authors);
    for (const r of results.slice(0, 6)) {
      if (sn && surname(r.authors) && surname(r.authors) !== sn) continue;
      if (normRec(r.title) === normRec(g.title)) continue; // mesmo título: já tentado
      found = await brEdition(r.title, r.authors || g.authors);
      if (found) break;
    }
  }
  if (!found) return null; // sem edição pt-BR confirmada: não exibe
  const authors = clean(found.authors, 300) || clean(g.authors, 300);
  return {
    title: clean(found.product_name, 300),
    authors,
    reason: reasonPt(g.reason, authors),
    cover_url: found.cover_url || g.cover_url || null,
    description: clean(found.description, 4000) || clean(g.description, 4000),
  };
}

async function localizeSavedRecommendations(userId) {
  // Converte/limpa recomendações antigas gravadas em inglês: as que têm
  // edição brasileira são reescritas com o título pt-BR; as demais somem.
  const pending = await db.all(
    'SELECT * FROM recommendations WHERE user_id = ? AND dismissed = 0 AND br_checked = 0',
    [userId]);
  for (const rec of pending) {
    let localized = null;
    try { localized = await localizeRecommendation(rec); } catch { localized = null; }
    if (localized) {
      await db.run(`UPDATE recommendations SET title = ?, authors = ?, reason = ?,
        cover_url = ?, description = ?, br_checked = 1 WHERE id = ?`,
        [localized.title, localized.authors, localized.reason,
          localized.cover_url, localized.description, rec.id]);
    } else {
      await db.run('UPDATE recommendations SET dismissed = 1, br_checked = 1 WHERE id = ?', [rec.id]);
    }
  }
}

const listRecommendations = (userId) => db.all(
  'SELECT * FROM recommendations WHERE user_id = ? AND dismissed = 0 ORDER BY id DESC', [userId]);

app.get('/api/recommendations', requireAuth, h(async (req, res) => {
  try { await localizeSavedRecommendations(req.user.id); } catch { /* mantém o que há */ }
  res.json({ recommendations: await listRecommendations(req.user.id) });
}));

app.post('/api/recommendations/:id/dismiss', requireAuth, h(async (req, res) => {
  await db.run('UPDATE recommendations SET dismissed = 1 WHERE id = ? AND user_id = ?',
    [Number(req.params.id), req.user.id]);
  res.json({ ok: true });
}));

async function aiRecommendations(books) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const liked = books.filter((b) => b.reading === 'read' || b.rating >= 4)
    .map((b) => `${b.title} (${b.authors}) nota ${b.rating || '-'}`).join('; ');
  const owned = books.map((b) => b.title).join('; ');
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'Você recomenda somente livros com edição publicada em português brasileiro. Responda só JSON: {"recommendations":[{"title":"","authors":"","reason":""}]} com 10 itens. O título deve ser EXATAMENTE o título da edição brasileira (nunca o título original em inglês) e o motivo em pt-BR.' },
        { role: 'user', content: `Livros que a pessoa leu/gostou: ${liked || 'nenhum ainda'}. NÃO recomende nenhum destes (já tem ou já quer): ${owned}` },
      ],
    }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}`);
  const data = await r.json();
  return JSON.parse(data.choices[0].message.content).recommendations || [];
}

async function heuristicRecommendations(books) {
  // Sem chave de IA: sugere outros livros dos autores mais presentes
  // (assuntos costumam vir em inglês e poluem a busca; autor é seguro).
  // Os candidatos ainda passam pela confirmação de edição brasileira.
  const counts = new Map();
  for (const b of books) {
    for (const a of b.authors.split(',').map((s) => s.trim()).filter(Boolean)) {
      counts.set(a, (counts.get(a) || 0) + 1);
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  const out = [];
  for (const author of top) {
    let results = [];
    try { results = await searchBooksPt(author); } catch { continue; }
    for (const r of results) {
      if (surname(r.authors) !== surname(author)) continue;
      out.push({ ...r, reason: `Porque você tem livros de ${author} na sua lista.` });
      if (out.length >= 24) break;
    }
    if (out.length >= 24) break;
  }
  return out;
}

app.post('/api/recommendations/generate', requireAuth, h(async (req, res) => {
  const books = await db.all('SELECT * FROM books WHERE user_id = ?', [req.user.id]);
  if (!books.length) return res.status(400).json({ error: 'Adicione alguns livros primeiro para gerar sugestões.' });
  const excluded = new Set(books.map((b) => normRec(b.title))); // já tem ou já está na lista
  let generated;
  try {
    generated = (await aiRecommendations(books)) ?? (await heuristicRecommendations(books));
  } catch {
    try { generated = await heuristicRecommendations(books); }
    catch { return res.status(502).json({ error: 'Não consegui gerar recomendações agora.' }); }
  }
  // Confirma a edição brasileira de cada candidata (título/motivo em pt-BR);
  // descarta as sem edição confirmada e as que ele já tem/quer.
  const fresh = [];
  const seen = new Set();
  const preSeen = new Set();
  const queue = generated.filter((g) => {
    if (!g?.title) return false;
    const t = normRec(g.title);
    if (excluded.has(t) || preSeen.has(t)) return false;
    preSeen.add(t);
    return true;
  });
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length && fresh.length < 6) {
      const g = queue.shift();
      let localized = null;
      try { localized = await localizeRecommendation(g); } catch { localized = null; }
      if (!localized) continue;
      const t = normRec(localized.title);
      if (!t || excluded.has(t) || seen.has(t)) continue;
      // Exclui também se o título brasileiro é variação de um que ele já tem.
      if ([...excluded].some((e) => e.length > 8 && (t.startsWith(e) || e.startsWith(t)))) continue;
      seen.add(t);
      fresh.push(localized);
    }
  }));
  for (const g of fresh.slice(0, 6)) {
    await db.run(
      `INSERT INTO recommendations (user_id, title, authors, reason, cover_url, description, br_checked)
       VALUES (?,?,?,?,?,?,1)`,
      [req.user.id, g.title, g.authors, g.reason, g.cover_url, g.description]);
  }
  try { await localizeSavedRecommendations(req.user.id); } catch { /* novas já estão ok */ }
  res.json({ recommendations: await listRecommendations(req.user.id), generated: Math.min(fresh.length, 6) });
}));


// ---------- capas/sinopses automáticas (backfill) ----------
const normTitle = (s) => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// Casamento estrito capa x livro: título E sobrenome do autor precisam
// corresponder. O critério antigo era só sobreposição de palavras do
// título (score >= 0,6, prefixo valia 2) sem conferir autor — foi assim
// que "A Última Carta de Amor" (Jojo Moyes) ganhou a capa de "A Última
// Carta" (Rebecca Yarros) e "Nas Montanhas da Loucura" (Lovecraft) a do
// mangá do Gou Tanabe. Kit/box/coleção completa e volume diferente são
// rejeitados; sem correspondência confirmada, vale a capa tipográfica.
const COVER_STOP = new Set(['a', 'o', 'as', 'os', 'um', 'uma', 'de', 'da', 'do', 'das', 'dos',
  'e', 'em', 'no', 'na', 'ao', 'the', 'of', 'and', 'an']);
const COVER_EXTRA_OK = new Set(['edicao', 'especial', 'comemorativa', 'aniversario',
  'colecionador', 'capa', 'dura', 'comum', 'brochura', 'alto', 'relevo', 'volume', 'vol',
  'livro', 'parte', 'supreme', 'luxo', 'definitiva', 'revisada', 'ampliada', 'ilustrada',
  'integral', 'ordem', 'arqueiros', 'outros', 'outras', 'contos', 'historias', 'sinistras',
  'terror', 'misterio', 'suspense', 'colecao', 'nova', 'novo', 'texto', 'original']);
const titleTokens = (s) => new Set(normTitle(s).split(' ')
  .map((w) => (/^\d+$/.test(w) ? String(parseInt(w, 10)) : w))
  .filter((w) => (w.length > 2 || /^\d+$/.test(w)) && !COVER_STOP.has(w)));

function coverMatchScore(title, authors, productName, productAuthors) {
  const book = titleTokens(title);
  const prod = titleTokens(productName);
  if (!book.size || !prod.size) return null;
  // Kit/box/obra completa não é o livro avulso (e vice-versa).
  for (const w of ['kit', 'box', 'completa', 'completo']) {
    if (prod.has(w) && !book.has(w)) return null;
  }
  // Volume: número diferente é outro livro; produto numerado por volume
  // para livro sem número também não confirma (ex.: "Vol. 8" de coleção).
  const bookNums = [...book].filter((w) => /^\d+$/.test(w));
  const prodNums = [...prod].filter((w) => /^\d+$/.test(w));
  if (bookNums.length && prodNums.length && !bookNums.some((n) => prodNums.includes(n))) return null;
  if (!bookNums.length && prodNums.length &&
      /\b(vol|volume|livro|parte)\b/.test(normTitle(productName))) return null;
  // Autor: com autor conhecido dos dois lados, sobrenome tem que bater.
  const sn = surname(authors);
  if (sn) {
    const prodSurnames = String(productAuthors || '').split(/[|;]/)
      .map((a) => surname(a.trim())).filter(Boolean);
    if (!prodSurnames.includes(sn)) return null;
  }
  const matched = [...book].filter((w) => prod.has(w)).length;
  const coverage = matched / book.size;
  const authorWords = new Set(normTitle(`${authors || ''} ${productAuthors || ''}`).split(' '));
  const extra = [...prod].filter((w) => !book.has(w) &&
    !COVER_EXTRA_OK.has(w) && !authorWords.has(w) && !/^\d+$/.test(w));
  const subset = extra.length === 0 && matched === prod.size;
  if (coverage < 0.8 && !(subset && matched >= 2)) return null;
  if (extra.length > 4) return null;
  return coverage * 10 - extra.length * 0.7 +
    (normTitle(title) === normTitle(productName) ? 3 : 0);
}

async function vtexLookup(host, title, authors = '', query = title) {
  const url = `https://${host}/api/catalog_system/pub/products/search?ft=` +
    `${encodeURIComponent(query)}&_from=0&_to=49`;
  const r = await fetch(url, { signal: AbortSignal.timeout(7000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`VTEX ${host} ${r.status}`);
  const products = await r.json();
  if (!Array.isArray(products) || !products.length) return null;
  const langOf = (p) => specValue(p, ['Idioma']);
  const authorsOf = (p) => (Array.isArray(p.Autor) ? p.Autor : [p.Autor])
    .filter(Boolean).join(' | ');
  const candidates = products.flatMap((p) => {
    // Só edição em português confirmada (catálogo também vende importado).
    if (!/portug/.test(normTitle(langOf(p)))) return [];
    const categories = Array.isArray(p.categories) ? p.categories : [];
    if (categories.length && !categories.some((c) => normTitle(c).includes('livros'))) return [];
    if (categories.some((c) => /manga|quadrinhos|graphic/.test(normTitle(c)))) return [];
    let score = coverMatchScore(title, authors, p.productName, authorsOf(p));
    if (score == null) return [];
    if (/portugal/.test(normTitle(langOf(p)))) score -= 2; // prefere edição brasileira
    return [[score, p]];
  });
  const best = candidates.sort((a, b) => b[0] - a[0])[0];
  if (!best) return null;
  const prod = best[1];
  const item = prod.items?.[0];
  const offer = item?.sellers?.[0]?.commertialOffer;
  return {
    product_name: prod.productName || '',
    language: langOf(prod),
    cover_url: item?.images?.[0]?.imageUrl || null,
    description: String(prod.description || specValue(prod, ['sinopse']) || '')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000),
    price_cents: offer?.Price > 0 ? Math.round(offer.Price * 100) : null,
    store_url: prod.link || null,
    pages: Number(specValue(prod, ['Páginas', 'Paginas', 'Número de Páginas'])) || null,
    year: Number(specValue(prod, ['Ano', 'Ano da Edição'])) || null,
    authors: authorsOf(prod),
    _score: best[0],
  };
}


// Busca nos dois catálogos tentando variantes do termo ("O Herdeiro
// Roubado (Vol. 1)" não acha nada; "O Herdeiro Roubado" acha) — o
// casamento continua sendo contra o título completo + autor.
async function catalogLookup(book) {
  const terms = [...new Set([
    book.title,
    book.title.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim(),
    book.title.split(/[—–-]/)[0].trim(),
  ].filter(Boolean))];
  let responded = false;
  for (const term of terms) {
    const settled = await Promise.allSettled([
      vtexLookup('www.livrariascuritiba.com.br', book.title, book.authors, term),
      vtexLookup('www.martinsfontespaulista.com.br', book.title, book.authors, term),
    ]);
    if (settled.some((r) => r.status === 'fulfilled')) responded = true;
    const hits = settled.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []))
      .sort((a, b) => b._score - a._score);
    if (hits.length) return { hits, responded };
  }
  return { hits: [], responded };
}

// Acha a capa certa do livro (título + autor confirmados). Lança erro se
// nenhuma fonte respondeu — assim a revalidação não apaga capa por falha
// de rede; sem correspondência confirmada devolve null (capa tipográfica).
async function findCorrectCover(book) {
  const { hits, responded: catalogResponded } = await catalogLookup(book);
  const found = hits.find((hit) => hit.cover_url);
  if (found) return { cover_url: found.cover_url, product_name: found.product_name, source: 'livraria' };
  let responded = catalogResponded;
  try {
    const results = await searchBooksPt(
      book.authors ? `${book.title} ${book.authors.split(',')[0]}` : book.title);
    responded = true;
    const hit = results
      .map((r) => [coverMatchScore(book.title, book.authors, r.title, r.authors), r])
      .filter(([score, r]) => score != null && r.cover_url)
      .sort((a, b) => b[0] - a[0])[0];
    if (hit) return { cover_url: hit[1].cover_url, product_name: hit[1].title, source: 'busca' };
  } catch { /* reserva indisponível */ }
  if (!responded) throw new Error('catálogos indisponíveis');
  return null;
}

async function enrichBook(book) {
  const needs = {};
  if (!book.cover_url || !book.description || !book.pages || !book.year) {
    let found = null;
    const { hits } = await catalogLookup(book);
    // Mescla as duas lojas preferindo a correspondência mais forte.
    for (const hit of hits) {
      found = found || {};
      for (const [k, v] of Object.entries(hit)) if (v && !found[k]) found[k] = v;
    }
    if (!found?.cover_url || !found?.description) {
      try {
        const results = await searchBooksPt(book.authors ? `${book.title} ${book.authors.split(',')[0]}` : book.title);
        const hit = results
          .map((r) => [coverMatchScore(book.title, book.authors, r.title, r.authors), r])
          .filter(([score]) => score != null)
          .sort((a, b) => b[0] - a[0])[0]?.[1];
        if (hit) {
          found = found || {};
          for (const [k, v] of Object.entries(hit)) if (v && !found[k]) found[k] = v;
        }
      } catch { /* sem fonte: mantém capa tipográfica */ }
    }
    if (found) {
      if (!book.cover_url && found.cover_url) needs.cover_url = found.cover_url;
      if (!book.description && found.description) needs.description = clean(found.description, 4000);
      if (!book.pages && found.pages) needs.pages = found.pages;
      if (!book.year && found.year) needs.year = found.year;
      if (!book.store_url && found.store_url) needs.store_url = found.store_url;
      if (!book.authors && found.authors) needs.authors = clean(formatCatalogAuthors(found.authors), 300);
    }
  }
  const keys = Object.keys(needs);
  if (keys.length) {
    await db.run(`UPDATE books SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
      [...keys.map((k) => needs[k]), book.id]);
  }
  return keys.length > 0;
}

app.post('/api/books/enrich', requireAuth, h(async (req, res) => {
  const rows = await db.all(
    `SELECT * FROM books WHERE user_id = ? AND (cover_url IS NULL OR cover_url = '' OR description = '')
     ORDER BY id LIMIT 60`, [req.user.id]);
  let enriched = 0;
  const queue = [...rows];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const book = queue.shift();
      try { if (await enrichBook(book)) enriched++; } catch { /* tenta o próximo */ }
    }
  }));
  const books = await db.all('SELECT * FROM books WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ enriched, checked: rows.length, books: books.map(bookOut) });
}));

// Revalida TODAS as capas já salvas: troca a que não corresponde ao livro
// (título + autor) pela capa confirmada; sem correspondência confirmada,
// remove a capa e volta a tipográfica. Não mexe em livro, posse, leitura
// nem avaliação — só em cover_url. Falha de rede mantém a capa atual.
app.post('/api/books/revalidate-covers', requireAuth, h(async (req, res) => {
  const rows = await db.all(
    'SELECT * FROM books WHERE user_id = ? ORDER BY id LIMIT 500', [req.user.id]);
  const summary = { checked: rows.length, kept: 0, filled: 0, replaced: 0, removed: 0, errors: 0 };
  const details = [];
  const queue = [...rows];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const book = queue.shift();
      let found;
      try {
        found = await findCorrectCover(book);
      } catch {
        summary.errors++; summary.kept++;
        continue;
      }
      if (found?.cover_url) {
        if (!book.cover_url) {
          await db.run('UPDATE books SET cover_url = ? WHERE id = ? AND user_id = ?',
            [found.cover_url, book.id, req.user.id]);
          summary.filled++;
          details.push({ title: book.title, action: 'filled', product: found.product_name });
        } else if (book.cover_url !== found.cover_url) {
          await db.run('UPDATE books SET cover_url = ? WHERE id = ? AND user_id = ?',
            [found.cover_url, book.id, req.user.id]);
          summary.replaced++;
          details.push({ title: book.title, action: 'replaced', product: found.product_name });
        } else summary.kept++;
      } else if (book.cover_url) {
        await db.run('UPDATE books SET cover_url = NULL WHERE id = ? AND user_id = ?',
          [book.id, req.user.id]);
        summary.removed++;
        details.push({ title: book.title, action: 'removed', product: null });
      } else summary.kept++;
    }
  }));
  const books = await db.all('SELECT * FROM books WHERE user_id = ? ORDER BY id', [req.user.id]);
  res.json({ ...summary, details, books: books.map(bookOut) });
}));

// ---------- importar por link de loja ----------
app.post('/api/books/import-link', requireAuth, h(async (req, res) => {
  const url = clean(req.body.url, 1000);
  let parsed;
  try { parsed = new URL(url); } catch { return res.status(400).json({ error: 'Link inválido.' }); }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return res.status(400).json({ error: 'Link inválido.' });
  }
  const storeName = parsed.hostname.replace(/^www\./, '');
  let title = ''; let authors = ''; let cover = null; let description = ''; let price = null;
  // Livrarias Curitiba / Martins Fontes: catálogo VTEX pelo slug do produto
  const vtexHosts = { 'livrariascuritiba.com.br': 'www.livrariascuritiba.com.br',
    'martinsfontespaulista.com.br': 'www.martinsfontespaulista.com.br' };
  const slug = parsed.pathname.split('/').filter(Boolean)[0] || '';
  const slugTitle = slug.replace(/-lv\d+$/i, '').replace(/-\d+$/, '').replace(/-/g, ' ');
  if (vtexHosts[storeName] && slugTitle) {
    try {
      const found = await vtexLookup(vtexHosts[storeName], slugTitle);
      if (found) {
        title = slugTitle.replace(/\b\w/g, (c) => c.toUpperCase());
        cover = found.cover_url; description = found.description;
        price = found.price_cents; authors = found.authors || '';
      }
    } catch { /* tenta ler a página */ }
  }
  if (!title) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(9000),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; MeuAcervoVirtual/1.0)' } });
      if (!r.ok) throw new Error(String(r.status));
      const html = (await r.text()).slice(0, 600000);
      const meta = (prop) => {
        const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i')) ||
          html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
        return m ? m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"') : '';
      };
      title = meta('og:title') || (html.match(/<title>([^<]+)<\/title>/i)?.[1] || '').trim();
      title = title.split(/\s*[|–—-]\s*(Amazon|Livrarias Curitiba|Mercado Livre|Magazine Luiza|Estante Virtual|Americanas).*$/i)[0].trim();
      cover = meta('og:image') || null;
      description = meta('og:description') || meta('description');
      authors = meta('book:author') || meta('author');
      const priceMatch = html.match(/"price"\s*:\s*"?(\d+(?:[.,]\d{2})?)"?/) ||
        html.match(/R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/);
      if (priceMatch) price = Math.round(parseFloat(priceMatch[1].replace(/\./g, '').replace(',', '.')) * 100) || null;
    } catch {
      return res.status(502).json({ error: 'Não consegui ler esse link (a loja pode bloquear leitura automática). Tente buscar pelo título ou adicionar manualmente.' });
    }
  }
  if (!title) return res.status(422).json({ error: 'Não encontrei o título do livro nesse link.' });
  const dup = await db.get('SELECT id FROM books WHERE user_id = ? AND lower(title) = lower(?)',
    [req.user.id, title]);
  if (dup) return res.status(409).json({ error: 'Esse livro já está na sua lista.', id: dup.id });
  const info = await db.run(
    `INSERT INTO books (user_id, title, authors, price_cents, cover_url, description,
       possession, reading, store_url, store_name) VALUES (?,?,?,?,?,?,'want','unread',?,?)`,
    [req.user.id, clean(title, 300), clean(authors, 300), price, cover,
      clean(description, 4000), url, storeName]);
  let book = await db.get('SELECT * FROM books WHERE id = ?', [Number(info.lastInsertRowid)]);
  try { await enrichBook(book); } catch { /* capa tipográfica resolve */ }
  book = await db.get('SELECT * FROM books WHERE id = ?', [book.id]);
  await logActivity(req.user.id, 'added_want', book);
  res.status(201).json({ book: bookOut(book) });
}));

// ---------- comunidade (amizades, estante somente leitura, feed) ----------
// Regras: só amigos aceitos veem a estante/feed um do outro; a privacidade
// por aba do dono é aplicada no servidor (inclusive escondendo campos);
// nenhuma rota da comunidade escreve em dados de outro usuário — as rotas
// de escrita de livros já filtram por user_id do logado.
const pairOf = (a, b) => (a < b ? [a, b] : [b, a]);
const maskEmail = (email) => {
  const [local, domain] = String(email).split('@');
  if (!domain) return '';
  return `${(local || '?').charAt(0)}***@${domain}`;
};
const publicPerson = (u, relationship = null) => ({
  id: u.id,
  name: u.name || 'Sem nome',
  email_masked: maskEmail(u.email),
  avatar_url: avatarUrl(u),
  relationship, // null | 'friends' | 'pending_sent' | 'pending_received'
});
async function relationshipBetween(me, other) {
  const [low, high] = pairOf(me, other);
  return db.get('SELECT * FROM friendships WHERE user_low = ? AND user_high = ?', [low, high]);
}
const relLabel = (row, me) => !row ? null
  : row.status === 'accepted' ? 'friends'
  : row.requester_id === me ? 'pending_sent' : 'pending_received';
async function privacyOf(userId) {
  const row = await db.get('SELECT * FROM privacy_settings WHERE user_id = ?', [userId]);
  return {
    show_want: row ? !!row.show_want : true,
    show_owned: row ? !!row.show_owned : true,
    show_read: row ? !!row.show_read : true,
    show_reading: row ? !!row.show_reading : true,
  };
}
async function areFriends(a, b) {
  const row = await relationshipBetween(a, b);
  return row?.status === 'accepted';
}

app.get('/api/community', requireAuth, h(async (req, res) => {
  const me = req.user.id;
  const rows = await db.all(
    `SELECT f.*, u.id AS other_id, u.name AS other_name, u.email AS other_email,
            u.photo_version AS other_photo_version
     FROM friendships f
     JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
     WHERE f.requester_id = ? OR f.addressee_id = ?
     ORDER BY f.id DESC`, [me, me, me]);
  const person = (r) => publicPerson(
    { id: r.other_id, name: r.other_name, email: r.other_email, photo_version: r.other_photo_version },
    relLabel(r, me));
  res.json({
    friends: rows.filter((r) => r.status === 'accepted').map(person),
    pending_received: rows.filter((r) => r.status === 'pending' && r.addressee_id === me).map(person),
    pending_sent: rows.filter((r) => r.status === 'pending' && r.requester_id === me).map(person),
    privacy: await privacyOf(me),
  });
}));

app.get('/api/community/search', requireAuth, h(async (req, res) => {
  const q = clean(req.query.q, 160).toLowerCase();
  if (q.length < 2) return res.json({ results: [] });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = await db.all(
    `SELECT id, name, email, photo_version FROM users
     WHERE id <> ? AND (lower(name) LIKE ? OR lower(email) LIKE ?)
     ORDER BY CASE WHEN lower(email) = ? THEN 0 ELSE 1 END, lower(name) LIMIT 20`,
    [req.user.id, like, like, q]);
  const results = [];
  for (const u of rows) {
    results.push(publicPerson(u, relLabel(await relationshipBetween(req.user.id, u.id), req.user.id)));
  }
  res.json({ results });
}));

app.post('/api/community/friends/request', requireAuth, h(async (req, res) => {
  const me = req.user.id;
  let other = null;
  if (Number.isInteger(req.body.user_id)) {
    other = await db.get('SELECT id, name, email, photo_version FROM users WHERE id = ?', [req.body.user_id]);
  } else if (req.body.email) {
    other = await db.get('SELECT id, name, email, photo_version FROM users WHERE email = ?',
      [clean(req.body.email, 160).toLowerCase()]);
  }
  if (!other) return res.status(404).json({ error: 'Não encontrei ninguém com esse e-mail.' });
  if (other.id === me) return res.status(400).json({ error: 'Você não pode adicionar a si mesmo.' });
  const existing = await relationshipBetween(me, other.id);
  if (existing?.status === 'accepted') {
    return res.status(409).json({ error: 'Vocês já são amigos.' });
  }
  if (existing?.status === 'pending') {
    if (existing.requester_id === me) {
      return res.status(409).json({ error: 'Pedido já enviado, aguardando aceite.' });
    }
    // A outra pessoa já tinha pedido: pedir de volta equivale a aceitar.
    await db.run("UPDATE friendships SET status = 'accepted' WHERE id = ?", [existing.id]);
    return res.json({ status: 'friends', person: publicPerson(other, 'friends') });
  }
  const [low, high] = pairOf(me, other.id);
  try {
    await db.run(
      `INSERT INTO friendships (requester_id, addressee_id, user_low, user_high, status)
       VALUES (?,?,?,?,'pending')`, [me, other.id, low, high]);
  } catch (e) {
    if (e.code === '23505' || /UNIQUE|duplicate key/i.test(String(e.message))) {
      return res.status(409).json({ error: 'Já existe um pedido entre vocês.' });
    }
    throw e;
  }
  res.status(201).json({ status: 'pending_sent', person: publicPerson(other, 'pending_sent') });
}));

app.post('/api/community/friends/:id/accept', requireAuth, h(async (req, res) => {
  const otherId = Number(req.params.id);
  const row = await relationshipBetween(req.user.id, otherId);
  if (!row || row.status !== 'pending' || row.addressee_id !== req.user.id) {
    return res.status(404).json({ error: 'Pedido de amizade não encontrado.' });
  }
  await db.run("UPDATE friendships SET status = 'accepted' WHERE id = ?", [row.id]);
  res.json({ status: 'friends' });
}));

app.post('/api/community/friends/:id/reject', requireAuth, h(async (req, res) => {
  const otherId = Number(req.params.id);
  const row = await relationshipBetween(req.user.id, otherId);
  if (!row || row.status !== 'pending' || row.addressee_id !== req.user.id) {
    return res.status(404).json({ error: 'Pedido de amizade não encontrado.' });
  }
  await db.run('DELETE FROM friendships WHERE id = ?', [row.id]);
  res.json({ ok: true });
}));

// Desfazer amizade ou cancelar pedido enviado.
app.delete('/api/community/friends/:id', requireAuth, h(async (req, res) => {
  const otherId = Number(req.params.id);
  const row = await relationshipBetween(req.user.id, otherId);
  if (!row) return res.status(404).json({ error: 'Amizade não encontrada.' });
  await db.run('DELETE FROM friendships WHERE id = ?', [row.id]);
  res.json({ ok: true });
}));

app.put('/api/community/privacy', requireAuth, h(async (req, res) => {
  const current = await privacyOf(req.user.id);
  const next = { ...current };
  for (const key of ['show_want', 'show_owned', 'show_read', 'show_reading']) {
    if (typeof req.body[key] === 'boolean') next[key] = req.body[key];
  }
  const vals = [next.show_want, next.show_owned, next.show_read, next.show_reading]
    .map((v) => (v ? 1 : 0));
  const existing = await db.get('SELECT user_id FROM privacy_settings WHERE user_id = ?', [req.user.id]);
  if (existing) {
    await db.run(`UPDATE privacy_settings SET show_want = ?, show_owned = ?,
      show_read = ?, show_reading = ? WHERE user_id = ?`, [...vals, req.user.id]);
  } else {
    await db.run(`INSERT INTO privacy_settings
      (user_id, show_want, show_owned, show_read, show_reading) VALUES (?,?,?,?,?)`,
      [req.user.id, ...vals]);
  }
  res.json({ privacy: next });
}));

// Estante do amigo: somente leitura e filtrada pela privacidade do dono.
app.get('/api/community/friends/:id/shelf', requireAuth, h(async (req, res) => {
  const friendId = Number(req.params.id);
  if (!(await areFriends(req.user.id, friendId))) {
    return res.status(403).json({ error: 'Só amigos aceitos podem ver a estante.' });
  }
  const friend = await db.get('SELECT id, name, email, photo_version FROM users WHERE id = ?', [friendId]);
  if (!friend) return res.status(404).json({ error: 'Pessoa não encontrada.' });
  const privacy = await privacyOf(friendId);
  const rows = await db.all('SELECT * FROM books WHERE user_id = ? ORDER BY id', [friendId]);
  const visible = [];
  for (const b of rows) {
    const inWant = b.possession === 'want' && privacy.show_want;
    const inOwned = b.possession === 'owned' && privacy.show_owned;
    const inRead = b.reading === 'read' && privacy.show_read;
    const inReading = b.reading === 'reading' && privacy.show_reading;
    if (!inWant && !inOwned && !inRead && !inReading) continue;
    visible.push({
      id: b.id,
      title: b.title,
      authors: b.authors,
      cover_url: b.cover_url,
      description: b.description,
      pages: b.pages,
      year: b.year,
      // Campos de abas ocultas não vazam nem dentro de um livro visível.
      possession: inWant || inOwned ? b.possession : 'none',
      reading: inRead || inReading ? b.reading : 'unread',
      price_cents: inWant ? b.price_cents : null,
      store_name: inWant ? b.store_name : null,
      priority: inWant ? b.priority : null,
      current_page: inReading ? b.current_page : null,
      rating: inRead ? b.rating : null,
      review: inRead ? b.review : '',
    });
  }
  res.json({
    person: publicPerson(friend, 'friends'),
    privacy,
    counts: {
      want: privacy.show_want ? rows.filter((b) => b.possession === 'want').length : null,
      owned: privacy.show_owned ? rows.filter((b) => b.possession === 'owned').length : null,
      read: privacy.show_read ? rows.filter((b) => b.reading === 'read').length : null,
      reading: privacy.show_reading ? rows.filter((b) => b.reading === 'reading').length : null,
    },
    books: visible,
  });
}));

// Feed: atividade recente dos amigos aceitos, respeitando a privacidade.
app.get('/api/community/feed', requireAuth, h(async (req, res) => {
  const me = req.user.id;
  const friendRows = await db.all(
    `SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS friend_id
     FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)`,
    [me, me, me]);
  if (!friendRows.length) return res.json({ events: [] });
  const ids = friendRows.map((r) => r.friend_id);
  const placeholders = ids.map(() => '?').join(',');
  const events = await db.all(
    `SELECT e.*, u.name AS user_name, u.photo_version AS user_photo_version FROM activity_events e
     JOIN users u ON u.id = e.user_id
     WHERE e.user_id IN (${placeholders})
     ORDER BY e.id DESC LIMIT 100`, ids);
  const privacyCache = new Map();
  const visible = [];
  for (const e of events) {
    if (!privacyCache.has(e.user_id)) privacyCache.set(e.user_id, await privacyOf(e.user_id));
    const p = privacyCache.get(e.user_id);
    const allowed = e.type === 'added_want' ? p.show_want
      : e.type === 'started_reading' ? p.show_reading
      : p.show_read; // finished_reading / rated
    if (!allowed) continue;
    visible.push({
      id: e.id, type: e.type, user_id: e.user_id, user_name: e.user_name || 'Sem nome',
      avatar_url: avatarUrl({ id: e.user_id, photo_version: e.user_photo_version }),
      book_title: e.book_title, book_authors: e.book_authors,
      cover_url: e.cover_url, rating: e.rating, created_at: e.created_at,
    });
    if (visible.length >= 50) break;
  }
  res.json({ events: visible });
}));

app.get('/api/health', (req, res) => res.json({ ok: true, db: db.kind }));

// Erros inesperados viram 500 em JSON (sem derrubar o processo).
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Arquivo grande demais.' });
  }
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'Erro interno. Tente de novo.' });
});

if (require.main === module) {
  dbReady
    .then(() => app.listen(PORT, () =>
      console.log(`${SITE_NAME} em http://localhost:${PORT} (banco: ${db.kind})`)))
    .catch((e) => { console.error('Falha ao iniciar o banco:', e.message); process.exit(1); });
}
module.exports = app;
