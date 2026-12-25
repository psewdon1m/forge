const { contextBridge, ipcRenderer } = require('electron');

function requirePlaybackGesture() {
  const mediaPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!navigator.userActivation.hasBeenActive && !navigator.userActivation.isActive) {
      return Promise.reject(new DOMException('Start media with a click or key press.', 'NotAllowedError'));
    }
    return mediaPlay.call(this);
  };
  document.addEventListener('play', event => {
    if (event.target instanceof HTMLMediaElement && !navigator.userActivation.hasBeenActive) event.target.pause();
  }, true);
}

if (process.argv.includes('--forge-cinema-playback')) {
  let videoWithControls;
  document.addEventListener('fullscreenchange', () => {
    const fullscreen = document.fullscreenElement;
    const video = fullscreen instanceof HTMLVideoElement ? fullscreen : fullscreen?.querySelector('video');
    if (video !== videoWithControls && videoWithControls) {
      videoWithControls.controls = true;
      videoWithControls = undefined;
    }
    if (video?.controls) {
      videoWithControls = video;
      video.controls = false;
    }
  });
} else {
  contextBridge.executeInMainWorld({ func: requirePlaybackGesture });
}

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
