// Light or dark, remembered on each device. Loaded in the page's head so the right colors are there from the start.
(() => {
  const root = document.documentElement, bar = document.querySelector('meta[name=theme-color]');
  const apply = () => {
    let dark = false; try { dark = localStorage.theme === 'dark'; } catch (e) { /* no storage: light */ }
    root.dataset.theme = dark ? 'dark' : 'light';
    bar.content = dark ? '#1c1a18' : '#f7ebd7';  // --bg in index.html
    dispatchEvent(new Event('theme'));
  };
  apply();
  addEventListener('storage', e => { if (e.key === 'theme' || e.key === null) apply(); });  // other open tabs follow
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.getElementById('theme');
    const show = () => { const on = root.dataset.theme === 'dark'; b.setAttribute('aria-checked', on); b.title = on ? 'Dark mode is on' : 'Dark mode is off'; };
    b.onclick = () => { localStorage.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'; apply(); };
    addEventListener('theme', show); show();
  });
})();
