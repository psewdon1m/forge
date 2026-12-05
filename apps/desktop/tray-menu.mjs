import { BrowserWindow, screen } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';

const preload = fileURLToPath(new URL('./tray-menu-preload.cjs', import.meta.url));
const width = 272;
const height = 112;
const gap = 5;

function menuBounds(anchor) {
  const area = screen.getDisplayNearestPoint(anchor).workArea;
  const trailingX = area.x + area.width - width - gap;
  const trailingY = area.y + area.height - height - gap;
  const preferredY = anchor.y - height - gap >= area.y ? anchor.y - height - gap : anchor.y + gap;
  return {
    x: Math.max(area.x + gap, Math.min(anchor.x - width + 12, trailingX)),
    y: Math.max(area.y + gap, Math.min(preferredY, trailingY)),
    width,
    height,
  };
}

export function createTrayMenu({ entryPath, openForge, quitForge, restoreTrayFocus }) {
  const entryUrl = pathToFileURL(entryPath).href;
  let popup;
  let ready;
  let requested;

  function hide() {
    requested = undefined;
    if (popup?.isVisible()) popup.hide();
  }

  function makePopup() {
    const menu = new BrowserWindow({
      width, height, title: 'Forge tray menu', frame: false, show: false, alwaysOnTop: true, skipTaskbar: true,
      roundedCorners: false, hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      backgroundColor: '#151514',
      webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    menu.removeMenu();
    menu.on('blur', hide);
    menu.on('closed', () => {
      if (popup !== menu) return;
      popup = undefined;
      ready = undefined;
      requested = undefined;
    });
    const contents = menu.webContents;
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.ipc.on('forge:tray-menu:action', (event, action) => {
      if (!menu.isVisible() || event.senderFrame?.parent || event.senderFrame?.url !== entryUrl) return;
      if (action === 'dismiss') {
        hide();
        restoreTrayFocus();
      }
      if (action === 'open' || action === 'quit') {
        hide();
        if (action === 'open') openForge();
        else quitForge();
      }
    });
    return menu;
  }

  async function showAtTray(bounds) {
    const anchor = bounds?.width > 0 && bounds?.height > 0
      ? { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }
      : screen.getCursorScreenPoint();
    const request = { anchor };
    requested = request;
    if (!popup) {
      popup = makePopup();
      ready = popup.loadFile(entryPath);
    }
    const menu = popup;
    try { await ready; }
    catch {
      if (!menu.isDestroyed()) menu.destroy();
      return;
    }
    if (requested !== request || menu.isDestroyed()) return;
    menu.setBounds(menuBounds(request.anchor));
    menu.show();
    menu.webContents.send('forge:tray-menu:shown');
  }

  return { showAtTray, hide, destroy: () => popup?.destroy() };
}
