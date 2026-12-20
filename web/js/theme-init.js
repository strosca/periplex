// Läuft vor dem ersten Rendern, damit das Farbschema nicht aufblitzt.
(function () {
  var t = null;
  try { t = localStorage.getItem('theme'); } catch (e) { /* privater Modus */ }
  if (t !== 'light' && t !== 'dark') {
    t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = t;
})();
