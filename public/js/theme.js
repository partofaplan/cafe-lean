// Theme choice: follow the device unless the person picked light or dark here.
// Loaded in <head> so the choice applies before the page paints.
(function(){
  const KEY = 'cafeLeanTheme';
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage blocked: follow the device */ }
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;

  const current = () => document.documentElement.dataset.theme
    || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  function label(button){
    const next = current() === 'dark' ? 'light' : 'dark';
    button.setAttribute('aria-label', `Switch to ${next} theme`);
    button.title = `Switch to ${next} theme`;
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', `/assets/icons.svg#${next === 'dark' ? 'moon' : 'sun'}`);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('themeToggle');
    if (!button) return;
    label(button);
    button.addEventListener('click', () => {
      const next = current() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem(KEY, next); } catch { /* not remembered, still applied */ }
      label(button);
    });
  });
})();
