/* Capture early CloudBox postMessage init/appearance frames before app.js loads. */
(function () {
  window.__cloudboxBuffer = [];
  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (data && typeof data === 'object' && typeof data.type === 'string' && data.type.indexOf('cloudbox:') === 0) {
      window.__cloudboxBuffer.push(data);
    }
  });
})();
