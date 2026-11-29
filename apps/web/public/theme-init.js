// Applies the saved theme before React renders, to avoid a light/dark flash.
(function () {
  var saved = localStorage.getItem('theme');
  var root = document.documentElement;
  if (saved === 'dark' || (saved !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
})();
