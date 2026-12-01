(() => {
  const scriptBase = new URL('.', document.currentScript.src);
  function bind(root) {
    if (!root || root.dataset.heroBound) return;
    let items;
    try { items = JSON.parse(root.dataset.heroItems || '[]'); } catch { return; }
    if (!Array.isArray(items) || !items.length) return;
    root.dataset.heroBound = '1';
    let index = 0;
    const render = (next) => {
      index = (next + items.length) % items.length;
      const item = items[index];
      root.dataset.heroIndex = String(index);
      root.querySelector('[data-hero-counter]').textContent = String(index + 1).padStart(2, '0');
      root.querySelector('[data-hero-name]').textContent = item.name;
      root.querySelector('[data-hero-line]').textContent = item.line;
      root.querySelector('[data-hero-app-name]').textContent = item.name;
      root.querySelector('[data-hero-meta]').textContent = item.category + ' · ' + item.platforms;
      root.querySelector('[data-hero-caption]').textContent = item.name;
      const version = root.querySelector('[data-hero-version]');
      if (version) version.textContent = (version.dataset.prefix || 'v') + item.version;
      const linkLabel = root.querySelector('[data-hero-link-label]');
      if (linkLabel) linkLabel.textContent = (linkLabel.textContent.split(' ')[0] || 'About') + ' ' + item.name;
      const image = root.querySelector('[data-hero-image]');
      image.src = new URL(item.image.replace(/^\/+/, ''), scriptBase).href;
      image.alt = item.name + ' interface';
      const link = root.querySelector('[data-hero-link]');
      const prefix = link.getAttribute('href').replace(/[^/]+\/?$/, '');
      link.href = prefix + item.slug + '/';
      root.querySelector('.hero-product-art').className = 'hero-product-art ' + item.color + ' has-hero-image';
      root.querySelectorAll('[data-hero-dot]').forEach((dot) => {
        const active = Number(dot.dataset.heroDot) === index;
        dot.classList.toggle('active', active);
        dot.setAttribute('aria-current', String(active));
      });
    };
    root.querySelector('[data-hero-action="previous"]').addEventListener('click', () => render(index - 1));
    root.querySelector('[data-hero-action="next"]').addEventListener('click', () => render(index + 1));
    root.querySelectorAll('[data-hero-dot]').forEach((dot) => dot.addEventListener('click', () => render(Number(dot.dataset.heroDot))));
  }
  const start = () => document.querySelectorAll('.hero-carousel').forEach(bind);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();
