/* Nome do site — trocar aqui (e em src/server.js) para renomear tudo. */
window.SITE_NAME = 'Meu Acervo Virtual';
document.title = window.SITE_NAME;
document.addEventListener('DOMContentLoaded', function () {
  document.querySelectorAll('[data-site-name]').forEach(function (el) {
    el.textContent = window.SITE_NAME;
  });
});
