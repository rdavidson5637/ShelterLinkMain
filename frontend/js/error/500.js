// Reloading this page only shows the error again. /launch sends people to
// their own home page, or to login if they are signed out.
document.getElementById('retryButton')?.addEventListener('click', () => {
  window.location.href = '/launch';
});
