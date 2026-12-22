(() => {
  const KEY = 'regent.theme';
  const system = matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    document.documentElement.dataset.theme = localStorage.getItem(KEY) ?? (system.matches ? 'light' : 'dark');
  };

  apply();
  system.addEventListener('change', apply);

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('theme').addEventListener('click', () => {
      localStorage.setItem(KEY, document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
      apply();
    });
  });
})();
