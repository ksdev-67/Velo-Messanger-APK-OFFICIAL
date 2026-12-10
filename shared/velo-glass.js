/* velo-glass.js - the Chats-header camera button opens "Add status" (same as New chat > Add Status). */
(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('#openCameraTip') : null;
    if (!t) return;
    var add = document.getElementById('sheetNewStatus');
    if (!add) return;
    e.stopPropagation(); e.preventDefault();
    add.click();
  }, true);
})();
