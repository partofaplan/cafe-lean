// Theme choice: follow the device unless the person picked light or dark here.
// Loaded in <head> so the choice applies before the page paints.
(function(){
  const KEY = 'cafeLeanTheme';
  const root = document.documentElement;
  const device = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  const deviceTheme = () => (device && device.matches ? 'dark' : 'light');

  function apply(saved){
    if (saved === 'light' || saved === 'dark') root.dataset.theme = saved; else delete root.dataset.theme;
  }
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage blocked: follow the device */ }
  apply(saved);

  const current = () => root.dataset.theme || deviceTheme();

  function label(){
    const button = document.getElementById('themeToggle');
    if (!button) return;
    const next = current() === 'dark' ? 'light' : 'dark';
    button.setAttribute('aria-label', `Switch to ${next} theme`);
    button.title = `Switch to ${next} theme`;
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', `/assets/icons.svg#${next === 'dark' ? 'moon' : 'sun'}`);
  }

  // The device switched (sunset, a system setting): the button must offer the right way round
  if (device && device.addEventListener) device.addEventListener('change', label);
  // Another tab of this site changed the theme: follow it
  window.addEventListener('storage', (e) => { if (e.key === KEY) { apply(e.newValue); label(); } });

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('themeToggle');
    if (!button) return;
    label();
    button.addEventListener('click', () => {
      const next = current() === 'dark' ? 'light' : 'dark';
      // Choosing what the device already asks for means "follow the device again":
      // nothing is saved, so the page keeps following it from then on
      const follow = next === deviceTheme();
      apply(follow ? null : next);
      try { if (follow) localStorage.removeItem(KEY); else localStorage.setItem(KEY, next); } catch { /* not remembered, still applied */ }
      label();
    });
  });
})();
