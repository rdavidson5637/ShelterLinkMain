const nav = document.querySelector('.site-nav');
const toggle = nav?.querySelector('.nav-toggle');
if (nav && toggle) {
  const closeNav = ({ restoreFocus = false } = {}) => {
    if (!nav.classList.contains('nav-open')) return;
    nav.classList.remove('nav-open');
    toggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) toggle.focus();
  };

  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('nav-open');
    toggle.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('nav-open')) {
      closeNav({ restoreFocus: true });
    }
  });

  document.addEventListener('click', (event) => {
    if (nav.classList.contains('nav-open') && !nav.contains(event.target)) {
      closeNav();
    }
  });
}
