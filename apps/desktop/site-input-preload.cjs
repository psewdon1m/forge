const { ipcRenderer } = require('electron');

let leftAlt = false;
function trackAlt(event) {
  if (event.isTrusted && (event.code === 'AltLeft' || event.key === 'Alt' && event.location === 1)) {
    leftAlt = event.type === 'keydown';
  }
}

window.addEventListener('keydown', trackAlt, true);
window.addEventListener('keyup', trackAlt, true);
window.addEventListener('blur', () => { leftAlt = false; });
window.addEventListener('wheel', event => {
  if (!event.isTrusted || !event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
    event.deltaY <= Math.abs(event.deltaX) || document.fullscreenElement) return;
  if (leftAlt) event.preventDefault();
  ipcRenderer.send('forge:site:wheel-input', leftAlt);
}, { capture: true, passive: false });
