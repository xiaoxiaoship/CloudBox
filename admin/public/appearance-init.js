(function () {
  try {
    document.documentElement.classList.add('appearance-boot');
    var preference = localStorage.getItem('cloudbox.admin.theme');
    var light = preference === 'light'
      || (preference === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.classList.toggle('theme-light', light);
  } catch (error) {
    // Ignore and let the app render normally.
  }
  // Safety fallback: reveal the app only if React has already rendered real UI.
  // The static #appearance-loader is the only startup screen; never reveal an
  // empty root or a legacy React fallback page just because loading is slow.
  window.setTimeout(function () {
    try {
      var root = document.getElementById('root');
      if (root === null || root.childElementCount === 0) return;
      var loader = document.getElementById('appearance-loader');
      if (loader) loader.hidden = true;
      document.documentElement.classList.remove('appearance-boot');
    } catch (error) {
      // Ignore.
    }
  }, 30000);
})();
