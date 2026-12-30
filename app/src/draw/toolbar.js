'use strict';
(() => {
  const brush = { ...window.Brush.defaults(), mode: 'pass' };
  const controls = window.Brush.controls(brush, (b) => window.api.setBrush({ ...b }));
  const undo = () => window.api.drawCommand('undo');

  document.getElementById('undo').addEventListener('click', undo);
  document.getElementById('clear').addEventListener('click', () => window.api.drawCommand('clear'));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') undo();
    else if (e.key === 'Escape') controls.set({ mode: 'pass' });
  });
  window.api.setBrush({ ...brush });
})();
