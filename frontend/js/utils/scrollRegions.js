/**
 * Wide tables scroll sideways on a phone. Someone using a keyboard can only
 * scroll what they can focus, so give those areas a tab stop, and take it
 * away again when everything fits.
 */
const SELECTOR = 'table, .table-wrapper, .overflow-auto';
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function needsTabStop({ scrollWidth, clientWidth, overflowX, hasFocusable }) {
  const scrolls = (overflowX === 'auto' || overflowX === 'scroll') && scrollWidth > clientWidth + 1;
  return scrolls && !hasFocusable;
}

function update() {
  document.querySelectorAll(SELECTOR).forEach((el) => {
    if (el.closest('.fc')) return;
    const wanted = needsTabStop({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: getComputedStyle(el).overflowX,
      hasFocusable: Boolean(el.querySelector(FOCUSABLE)),
    });
    if (wanted && !el.hasAttribute('tabindex')) {
      el.tabIndex = 0;
      el.dataset.scrollStop = '';
    } else if (!wanted && 'scrollStop' in el.dataset) {
      el.removeAttribute('tabindex');
      delete el.dataset.scrollStop;
    }
  });
}

if (typeof document !== 'undefined') {
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  };
  const start = () => {
    queue();
    new MutationObserver(queue).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', queue);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
