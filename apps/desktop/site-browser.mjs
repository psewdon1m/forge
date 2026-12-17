import { app, BrowserWindow, View, WebContentsView, session } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { allowedSiteUrl, clearSiteSession, denySitePermissions, guardSiteNetwork, publicSiteUrl, siteReference, siteViewOptions } from './site-policy.mjs';
import { SiteDownloads } from './site-downloads.mjs';
import { SiteProfileState } from './site-profile-state.mjs';
import { startVless, vlessOutbound } from './site-vless.mjs';
import { probeCinemaPlayer } from './cinema-player.mjs';

const blockedProxy = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' };

const clearing = new Set();
const externalError = 'Only HTTPS pages without embedded credentials can open in Web.';
const siteInputPreload = fileURLToPath(new URL('./site-input-preload.cjs', import.meta.url));

function primaryVideo(action) {
  const videos = [...document.querySelectorAll('video')].filter(video => video.srcObject || video.currentSrc || video.querySelector('source'));
  const size = video => {
    const bounds = video.getBoundingClientRect();
    return bounds.width * bounds.height;
  };
  const playing = video => !video.paused && !video.ended;
  videos.sort((a, b) => Number(playing(b)) - Number(playing(a)) || size(b) - size(a));
  const video = videos[0];
  if (!video) return null;
  if (action === 'pause') video.pause();
  if (action === 'play') return video.play().then(() => ({ playing: playing(video), area: size(video) }));
  return { playing: playing(video), area: size(video) };
}

function sitePartition(projectId, plainId, anonymous) {
  return (anonymous ? '' : 'persist:') + 'forge-site-' + projectId + '-' + plainId;
}

function openSiteSession(partition) {
  if (!partition.startsWith('persist:')) return session.fromPartition(partition, { cache: false });
  if (process.platform !== 'win32') return session.fromPartition(partition);
  const sessionData = app.getPath('sessionData');
  const previous = path.join(sessionData, 'Partitions', partition.slice('persist:'.length));
  // Chromium's Windows cookie store can fall back to the partition root, but its SQLite journal still needs a path below MAX_PATH.
  if (path.join(previous, 'Cookies-journal').length < 260) return session.fromPartition(partition);
  const key = createHash('sha256').update(partition).digest('hex').slice(0, 32);
  const compact = path.join(sessionData, 'Sites', key);
  if (!existsSync(compact) && existsSync(previous)) {
    mkdirSync(path.dirname(compact), { recursive: true });
    renameSync(previous, compact);
  }
  return session.fromPath(compact);
}

function navigationFailure(code, description) {
  if (code === -106 || code === -102 || code === -105 || code === -109 || code === -118) {
    return 'Web is unreachable. Check the connection and reload.';
  }
  if (description.startsWith('ERR_CERT_')) return 'The site certificate could not be verified.';
  return 'The page could not load. Check the address or reload.';
}

export async function purgeSiteBrowser(projectId, plainId, anonymous, browser) {
  const partition = sitePartition(projectId, plainId, anonymous);
  clearing.add(partition);
  try {
    await browser?.close(true);
    const profile = openSiteSession(partition);
    await new SiteProfileState(profile).purge();
    await clearSiteSession(profile);
    await profile.clearCache();
    await profile.cookies.flushStore();
    await profile.setProxy({ mode: 'system' });
  } finally {
    clearing.delete(partition);
  }
}

export class SiteBrowser {
  #window;
  #partition;
  #profile;
  #view;
  #viewport;
  #cinema;
  #journalInset = 0;
  #controls;
  #local;
  #frame;
  #playback;
  #ready;
  #muted = false;
  #tunnel;
  #proxyAbort;
  #proxy = 'off';
  #route;
  #xrayExecutable;
  #trackAlt;
  #leftAltDown;
  #onHardReload;
  #bounds;
  #popup;
  #candidate;
  #downloads;
  #closed = false;
  #clearing = false;
  #state = {
    address: '', title: '', status: 'Enter an HTTPS address to open a page.', level: 'ready',
  };

  constructor(window, { projectId, plainId, anonymous, profileDirectory, preferencesDirectory, xrayExecutable, configureTestCertificate, trackAlt, leftAltDown, onHardReload, url, cinema = false }) {
    this.#window = window;
    this.#cinema = cinema;
    this.#partition = sitePartition(projectId, plainId, anonymous);
    if (clearing.has(this.#partition)) throw new Error('Web is clearing');
    this.#profile = openSiteSession(this.#partition);
    denySitePermissions(this.#profile);
    configureTestCertificate?.(this.#profile);
    this.#local = new SiteProfileState(this.#profile, preferencesDirectory);
    this.#xrayExecutable = xrayExecutable;
    if (this.#local.proxyRequired) this.#route = null;
    guardSiteNetwork(this.#profile, () => this.#route, !cinema);
    this.#state.address = allowedSiteUrl(url) ?? '';
    this.#muted = this.#local.settings.muted === true;
    this.#trackAlt = trackAlt;
    this.#leftAltDown = leftAltDown;
    this.#onHardReload = onHardReload;
    this.#downloads = new SiteDownloads(this.#profile, profileDirectory, () => this.#emit());
    window.on('resize', this.#layout);
    this.#ready = (async () => {
      if (this.#local.proxyRequired) {
        await this.#profile.setProxy(blockedProxy);
        await this.#profile.closeAllConnections();
      }
      await this.#local.restore();
      if (this.#closed) { this.#local.stop(); return; }
      if (this.#local.proxyRequired && !this.#local.proxy) {
        this.#proxy = 'error';
        this.#report('error', 'The saved VLESS link could not be read. Set it again or disconnect.');
      } else if (this.#local.proxy) {
        await this.#configureProxy(this.#local.proxy, false);
      } else {
        await this.#profile.setProxy({ mode: 'system' });
      }
    })().catch(() => {
      if (this.#local.proxyRequired) this.#proxy = 'error';
      this.#report('error', 'The Web profile could not be fully restored.');
    });
    if (url) void this.navigate(url);
  }

  #emit() {
    if (this.#closed || !this.#controls) return;
    const contents = this.#view?.webContents;
    const history = contents?.navigationHistory;
    this.#controls.update({
      ...this.#state,
      publicUrl: publicSiteUrl(this.#state.address),
      muted: this.#muted,
      proxy: this.#proxy,
      canBack: history?.canGoBack() ?? false,
      canForward: history?.canGoForward() ?? false,
      hasPage: Boolean(this.#view),
      loginOrigin: this.#candidate ? new URL(this.#candidate).origin : null,
      loginOpen: Boolean(this.#popup),
      clearing: this.#clearing,
      download: this.#downloads?.state ?? null,
    });
  }

  #layout = () => {
    if (!this.#view) return;
    const { width, height } = this.#window.getContentBounds();
    const box = this.#bounds;
    const x = box && Math.max(0, box.x);
    const y = box && Math.max(0, box.y);
    const viewWidth = box && Math.min(width - x, box.x + box.width - x);
    const viewHeight = box && Math.min(height - y, box.y + box.height - y);
    this.#syncAudio();
    if (!this.#controls || !box || viewWidth < 1 || viewHeight < 1) {
      this.#view.setVisible(false);
      this.#viewport?.setVisible(false);
      return;
    }
    if (this.#viewport) {
      this.#viewport.setBounds({ x, y, width: Math.max(1, viewWidth - this.#journalInset), height: viewHeight });
      this.#view.setBounds({ x: 0, y: 0, width: viewWidth, height: viewHeight });
      this.#viewport.setVisible(true);
    } else this.#view.setBounds({ x, y, width: viewWidth, height: viewHeight });
    this.#view.setVisible(true);
  };

  get cinema() { return this.#cinema; }

  get cinemaAddress() {
    return this.#cinema && !this.#closed && this.#view?.getVisible() && this.#state.level === 'ready'
      ? publicSiteUrl(this.#state.address) : null;
  }

  async inspectCinema(mode) {
    const address = this.cinemaAddress;
    const view = this.#view;
    if (!address || !view || this.#popup) return null;
    const result = await probeCinemaPlayer(view.webContents, view.getBounds(), mode);
    return view === this.#view && address === this.cinemaAddress ? result : null;
  }

  focusCinema(journal) {
    if (!this.#cinema || !this.#view?.getVisible()) return;
    const contents = journal ? this.#window.webContents : this.#view.webContents;
    contents.focus();
  }

  attach(controls) {
    this.#controls = controls;
    this.#downloads.acceptFrom(this.#view?.webContents);
    this.#layout();
    this.#emit();
  }

  detach() {
    this.#controls = undefined;
    this.#bounds = undefined;
    this.#journalInset = 0;
    this.#candidate = undefined;
    this.#closePopup();
    this.#downloads.acceptFrom(undefined);
    this.#downloads.cancel();
    this.#layout();
    void this.#local.flush().catch(() => {});
  }

  #syncAudio() {
    this.#view?.webContents.setAudioMuted(this.#muted || !this.#controls || !this.#bounds);
    this.#popup?.webContents.setAudioMuted(this.#muted);
  }

  toggleMute() {
    this.#local.save({ muted: !this.#muted });
    this.#muted = !this.#muted;
    this.#syncAudio();
    this.#emit();
  }

  async preview(loaded = false, maxWidth = 768) {
    const contents = this.#view?.webContents;
    if (!contents || this.#controls || this.#clearing || !this.#state.address || this.#window.isMinimized() ||
        !this.#window.isVisible() || (loaded && (this.#state.level !== 'ready' || contents.isLoadingMainFrame()))) return null;
    this.#frame ??= contents.capturePage(undefined, { stayHidden: true, stayAwake: true }).then(image => {
      if (this.#closed || this.#view?.webContents !== contents || this.#controls || image.isEmpty()) return null;
      const { width } = image.getSize();
      const preview = width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image;
      return 'data:image/jpeg;base64,' + preview.toJPEG(74).toString('base64');
    }).catch(() => null).finally(() => { this.#frame = undefined; });
    return this.#frame;
  }

  async previewPlayback(action) {
    const contents = this.#view?.webContents;
    if (!contents || this.#controls || this.#clearing || contents.isDestroyed()) return undefined;
    if (!action && this.#playback?.contents === contents && performance.now() - this.#playback.time < 650) {
      return this.#playback.result;
    }
    const inspect = async () => {
      const frames = contents.mainFrame.framesInSubtree.slice(0, 16);
      const candidates = (await Promise.all(frames.map(async frame => {
        const status = await frame.executeJavaScript('(' + primaryVideo + ')()', false).catch(() => null);
        return status ? { ...status, frame } : null;
      }))).filter(Boolean);
      candidates.sort((a, b) => Number(b.playing) - Number(a.playing) || b.area - a.area);
      const candidate = candidates[0];
      if (!candidate || this.#view?.webContents !== contents || this.#controls) return undefined;
      if (!action) return candidate.playing;
      const next = await candidate.frame.executeJavaScript('(' + primaryVideo + ')(' + JSON.stringify(action) + ')',
        action === 'play').catch(() => null);
      return next?.playing;
    };
    const result = inspect().catch(() => undefined);
    this.#playback = { contents, time: performance.now(), result };
    return result;
  }

  async snapshot(address) {
    await this.#ready;
    if (this.#closed || this.#proxy === 'error' || this.#proxy === 'connecting' || !allowedSiteUrl(address)) return null;
    const contents = this.#view?.webContents ?? this.#makeView();
    let committed = false;
    const recordNavigation = (_event, url, status) => {
      committed = status >= 200 && Boolean(allowedSiteUrl(url));
    };
    const { promise: documentReady, resolve: onReady } = Promise.withResolvers();
    contents.on('did-navigate', recordNavigation);
    contents.once('dom-ready', onReady);
    try {
      const loading = this.#load(address);
      // Give subresources a chance to finish without waiting for every request.
      await Promise.race([loading, documentReady.then(() => delay(250))]);
      if (!committed) return null;
      for (let attempt = 0; attempt < 4 && !this.#closed; attempt++) {
        const image = await this.preview(false, 400);
        if (image && !contents.isDestroyed()) {
          const title = siteReference(contents.getURL(), contents.getTitle())?.title ?? '';
          return { image, title };
        }
        await delay(150);
      }
      return null;
    } finally {
      contents.off('did-navigate', recordNavigation);
      contents.off('dom-ready', onReady);
    }
  }

  async setProxy(link) {
    await this.#ready;
    if (this.#closed || !this.#controls || this.#proxy === 'connecting') return false;
    return this.#configureProxy(link);
  }

  async #configureProxy(link, save = true) {
    const enabled = link !== null;
    this.#route = null;
    this.#proxy = 'connecting';
    this.#candidate = undefined;
    this.#closePopup();
    this.#removeView();
    this.#emit();
    this.#proxyAbort?.abort();
    const operation = new AbortController();
    this.#proxyAbort = operation;
    try {
      if (save && enabled) {
        try { vlessOutbound(link); }
        catch (error) {
          this.#local.save({ proxy: null, proxyRequired: true });
          throw error;
        }
        this.#local.save({ proxy: link });
      }
      await this.#profile.setProxy(enabled ? blockedProxy : { mode: 'system' });
      await this.#profile.closeAllConnections();
      this.#tunnel?.close();
      this.#tunnel = undefined;
      operation.signal.throwIfAborted();
      if (enabled) {
        this.#tunnel = await startVless(this.#xrayExecutable, link, operation.signal, () => {
          this.#route = null;
          operation.abort();
          void this.#profile.setProxy(blockedProxy).catch(() => {});
          void this.#profile.closeAllConnections().catch(() => {});
          this.#candidate = undefined;
          this.#closePopup();
          this.#removeView();
          this.#proxy = 'error';
          this.#report('error', 'Xray stopped. Web access is blocked. Reconnect VLESS or disconnect it explicitly.');
        });
        const { proxyRules, resolved } = this.#tunnel;
        await this.#profile.setProxy({ ...blockedProxy, proxyRules });
        if (await this.#profile.resolveProxy('https://127.0.0.1/') !== resolved) {
          throw new Error('The browser did not apply the Web proxy.');
        }
      }
      operation.signal.throwIfAborted();
      if (save && !enabled) this.#local.save({ proxy: null });
      this.#route = this.#tunnel?.resolved;
      this.#proxy = enabled ? 'on' : 'off';
      this.#report('ready', enabled ? 'This Web is restricted to its VLESS proxy.' : 'VLESS disconnected.');
      if (save && this.#state.address) this.#load(this.#state.address);
      return true;
    } catch (error) {
      operation.abort();
      this.#tunnel?.close();
      this.#tunnel = undefined;
      if (!this.#closed) {
        this.#route = null;
        await this.#profile.setProxy(blockedProxy).catch(() => {});
        await this.#profile.closeAllConnections().catch(() => {});
        this.#proxy = 'error';
        const reason = /^(?:Xray|The built-in Xray|The VLESS server|The browser did not|The operating system|Enter |This VLESS |This REALITY )/.test(error.message)
          ? error.message : 'The VLESS settings could not be applied.';
        this.#report('error', reason + ' Web access is blocked.');
      }
      return false;
    }
  }

  setBounds(bounds, journalInset = 0) {
    this.#bounds = bounds;
    this.#journalInset = journalInset;
    this.#layout();
  }

  #report(level, status) {
    this.#state = { ...this.#state, level, status };
    this.#emit();
  }

  #protect(contents, popup) {
    const check = event => {
      if (allowedSiteUrl(event.url) || (!event.isMainFrame && event.url === 'about:blank')) return;
      event.preventDefault();
      if (event.isMainFrame) this.#report('error', externalError);
    };
    contents.on('will-frame-navigate', check);
    contents.on('will-redirect', check);
    contents.setWindowOpenHandler(({ url }) => {
      const candidate = allowedSiteUrl(url);
      if (candidate && this.#controls && !popup && !this.#popup) {
        this.#candidate = candidate;
        this.#report('ready', 'A sign-in or new page request is available.');
      } else {
        this.#report('error', 'Web blocked a new window.');
      }
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
  }

  #makeView() {
    const options = siteViewOptions(this.#profile, !this.#cinema);
    options.webPreferences.preload = siteInputPreload;
    options.webPreferences.backgroundThrottling = false;
    if (this.#cinema) options.webPreferences.additionalArguments = ['--forge-cinema-playback'];
    const view = new WebContentsView(options);
    this.#view = view;
    const contents = view.webContents;
    const active = () => !this.#closed && this.#view === view;
    let htmlFullscreen = false;
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 1024, height: 640 });
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    this.#syncAudio();
    if (this.#cinema) {
      this.#viewport = new View();
      this.#viewport.setVisible(false);
      this.#viewport.addChildView(view);
    }
    this.#window.contentView.addChildView(this.#viewport ?? view);
    this.#protect(contents, false);
    this.#downloads.acceptFrom(this.#controls ? contents : undefined);
    contents.on('enter-html-full-screen', () => { htmlFullscreen = true; });
    contents.on('leave-html-full-screen', () => { htmlFullscreen = false; });
    contents.on('before-input-event', (event, input) => {
      this.#trackAlt(input);
      if (active() && view.getVisible() && !this.#popup && input.type === 'keyDown' && input.control &&
          !input.alt && !input.meta && !input.isComposing &&
          (input.code === 'KeyR' || input.key.toLowerCase() === 'г')) {
        event.preventDefault();
        if (!input.isAutoRepeat) this.history(input.shift ? 'hard-reload' : 'reload');
        return;
      }
      if (this.#cinema && active() && view.getVisible() && !this.#popup && this.#controls?.onCinemaShortcut &&
          input.type === 'keyDown' && input.key === 'Tab' && !input.isComposing && !input.shift && !input.alt && !input.meta) {
        event.preventDefault();
        if (!input.isAutoRepeat) this.#controls.onCinemaShortcut(input.control ? 'capture' : 'toggle');
        return;
      }
      if (!active() || !view.getVisible() || this.#popup || htmlFullscreen ||
        input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat || input.isComposing ||
        input.control || input.alt || input.shift || input.meta) return;
      event.preventDefault();
      this.#controls?.onEscape();
    });
    let lastBackWheel = -Infinity;
    contents.ipc.on('forge:site:wheel-input', (event, observedLeftAlt) => {
      if (!active() || !view.getVisible() || this.#popup || htmlFullscreen || event.senderFrame !== contents.mainFrame ||
        (observedLeftAlt !== true && !this.#leftAltDown())) return;
      const now = performance.now();
      if (now - lastBackWheel >= 160) this.#controls?.onWheelBack();
      lastBackWheel = now;
    });
    contents.on('did-start-navigation', event => {
      if (!active() || !event.isMainFrame || event.isSameDocument) return;
      this.#candidate = undefined;
      this.#report('loading', 'Loading page…');
    });
    contents.on('did-navigate', (_event, address, code) => {
      if (!active() || !allowedSiteUrl(address)) return;
      this.#state.address = address;
      this.#state.title = '';
      if (code === 401 || code === 403) this.#report('error', 'The site requires sign-in or denied access.');
      else if (code >= 400) this.#report('error', 'The site returned HTTP ' + code + '.');
      else this.#report('ready', 'Page loaded.');
    });
    contents.on('did-navigate-in-page', (_event, address, isMainFrame) => {
      if (!active() || !isMainFrame || !allowedSiteUrl(address)) return;
      this.#state.address = address;
      this.#emit();
    });
    contents.on('page-title-updated', (_event, title) => {
      if (!active()) return;
      this.#state.title = siteReference(this.#state.address, title)?.title ?? '';
      this.#emit();
    });
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!active() || !isMainFrame || code === -3) return;
      this.#report('error', this.#proxy === 'on' && !description.startsWith('ERR_CERT_')
        ? 'The VLESS route could not load this page. Web access remains restricted to the proxy.'
        : navigationFailure(code, description));
    });
    contents.on('did-stop-loading', () => {
      if (!active()) return;
      if (this.#state.level === 'loading') this.#report('ready', 'Navigation stopped.');
      else this.#emit();
    });
    contents.on('render-process-gone', () => {
      if (!active()) return;
      this.#removeView();
      this.#report('error', 'The page process closed. Open the address again.');
    });
    this.#layout();
    return contents;
  }

  async navigate(address) {
    await this.#ready;
    if (this.#closed || this.#clearing || this.#proxy === 'error' || this.#proxy === 'connecting') return;
    void this.#load(address);
  }

  #load(address) {
    const url = allowedSiteUrl(address);
    if (!url) {
      this.#report('error', externalError);
      return;
    }
    const contents = this.#view?.webContents ?? this.#makeView();
    this.#state.address = url;
    this.#report('loading', 'Loading page…');
    return contents.loadURL(url).catch(error => {
      if (!this.#closed && this.#view?.webContents === contents && this.#state.level === 'loading' && error.code !== 'ERR_ABORTED') {
        this.#report('error', navigationFailure(Number(error.errno), String(error.code ?? '')));
      }
    });
  }

  history(action) {
    if (this.#closed || this.#clearing || !this.#view) return;
    const contents = this.#view.webContents;
    const history = contents.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    if (action === 'forward' && history.canGoForward()) history.goForward();
    if (action === 'reload') contents.reload();
    if (action === 'hard-reload') {
      contents.reloadIgnoringCache();
      this.#onHardReload?.();
    }
  }

  startLogin() {
    if (this.#closed || this.#clearing || this.#popup || !this.#candidate) return false;
    const url = this.#candidate;
    this.#candidate = undefined;
    const popup = new BrowserWindow({
      ...siteViewOptions(this.#profile, !this.#cinema),
      parent: this.#window, modal: true, autoHideMenuBar: true,
      title: 'Forge Web sign-in', width: 780, height: 670,
      show: this.#window.isVisible(),
    });
    this.#popup = popup;
    popup.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    this.#syncAudio();
    popup.removeMenu();
    this.#protect(popup.webContents, true);
    const setTitle = address => {
      const target = allowedSiteUrl(address);
      if (target && !popup.isDestroyed()) popup.setTitle('Forge Web sign-in · ' + new URL(target).origin);
    };
    popup.on('page-title-updated', event => event.preventDefault());
    popup.webContents.on('did-navigate', (_event, address, code) => {
      setTitle(address);
      if (code === 401 || code === 403) this.#report('error', 'The sign-in window needs authorization or denied access.');
    });
    popup.webContents.on('did-fail-load', (_event, code, reason, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.#report('error', navigationFailure(code, reason));
    });
    popup.once('closed', () => {
      if (this.#popup !== popup) return;
      void this.#local.flush().catch(() => {});
      this.#popup = undefined;
      this.#report('ready', 'Sign-in window closed. Reload the page to check the session.');
    });
    setTitle(url);
    this.#emit();
    void popup.loadURL(url).catch(() => {});
    return true;
  }

  discardLogin() {
    this.#candidate = undefined;
    this.#report('ready', 'Window request dismissed.');
  }

  saveDownload() {
    return this.#downloads.save(this.#window);
  }

  cancelDownload() {
    this.#downloads.cancel();
  }

  dismissDownload() {
    this.#downloads.dismiss();
  }

  async clear() {
    if (this.#closed || this.#clearing || !this.#controls) return false;
    this.#clearing = true;
    clearing.add(this.#partition);
    this.#candidate = undefined;
    this.#closePopup();
    this.#downloads.cancel();
    this.#removeView();
    this.#state = { address: '', title: '', status: 'Clearing site data…', level: 'loading' };
    this.#emit();
    try {
      await this.#local.clearJournal();
      await clearSiteSession(this.#profile);
      this.#report('ready', 'Web data cleared. Open the address and sign in again.');
      return true;
    } catch {
      this.#report('error', 'Web data could not be fully cleared. Try Clear site data again.');
      return false;
    } finally {
      this.#clearing = false;
      clearing.delete(this.#partition);
      if (!this.#closed) this.#local.watch();
      this.#emit();
    }
  }

  #removeView() {
    const view = this.#view;
    if (!view) return;
    this.#view = undefined;
    this.#downloads.acceptFrom(undefined);
    if (!this.#window.isDestroyed()) this.#window.contentView.removeChildView(this.#viewport ?? view);
    this.#viewport?.removeChildView(view);
    this.#viewport = undefined;
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  #closePopup() {
    const popup = this.#popup;
    this.#popup = undefined;
    if (popup && !popup.isDestroyed()) popup.destroy();
  }

  resourcePids() {
    const page = this.#view?.webContents;
    const login = this.#popup && !this.#popup.isDestroyed() ? this.#popup.webContents : undefined;
    return [this.#tunnel?.pid, ...[page, login].flatMap(contents =>
      contents && !contents.isDestroyed() ? [contents.getOSProcessId()] : [])];
  }

  close(purge = false) {
    this.#closed = true;
    this.#route = null;
    this.#proxyAbort?.abort();
    this.#tunnel?.close();
    if (purge) this.#local.stop();
    const saved = purge ? this.#ready.then(() => this.#local.purge())
      : this.#local.flush().catch(() => {}).finally(() => this.#local.stop());
    this.#window.off('resize', this.#layout);
    this.#downloads.close();
    this.#closePopup();
    this.#removeView();
    return saved;
  }
}
