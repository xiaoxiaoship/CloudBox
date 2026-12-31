(function () {
  try {
    // Keep the guest tab title correct before React finishes mounting.
    if (/^\/guest\/[a-f0-9]+\/?$/.test(window.location.pathname)) {
      document.title = 'CloudBox访客访问';
    }
  } catch (error) {
    // Ignore title initialization failures.
  }
})();
