import { app, BrowserWindow, ImageView, nativeImage, WebContentsView, session } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { inspectLink } from './link-policy.mjs';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { allowedSiteUrl, clearSiteSession, denySitePermissions, guardSiteNetwork, publicSiteUrl, siteReference, siteViewOptions } from './site-policy.mjs';
import { SiteDownloads } from './site-downloads.mjs';
import { SiteProfileState } from './site-profile-state.mjs';
import { startVless, vlessOutbound } from './site-vless.mjs';
import { controlCinemaPlayer, probeCinemaPlayer } from './cinema-player.mjs';

const blockedProxy = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' };

const clearing = new Set();
const externalError = 'Only HTTPS pages without embedded credentials can open in Web.';
const siteInputPreload = fileURLToPath(new URL('./site-input-preload.cjs', import.meta.url));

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

export function readSiteProxy(projectId, plainId, anonymous) {
  const local = new SiteProfileState(openSiteSession(sitePartition(projectId, plainId, anonymous)));
  return { required: local.proxyRequired, link: local.proxy };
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
  #cinemaFullscreen = false;
  #ownsCinemaFullscreen = false;
  #notice;
  #noticeTimer;
  #foreground = [];
  #foregroundGeneration = 0;
  #cinema;
  #controls;
  #local;
  #frame;
  #ready;
  #muted = false;
  #tunnel;
  #proxyAbort;
  #proxy = 'off';
  #route;
  #pending;
  #approved;
  #inspection;
  #fixture;
  #onInspection;
  #upstream;
  #xrayExecutable;
  #trackAlt;
  #leftAltDown;
  #onHardReload;
  #onProxyFailure;
  #bounds;
  #cinemaChat = false;
  #popup;
  #candidate;
  #downloads;
  #closed = false;
  #clearing = false;
  #state = {
    address: '', title: '', status: 'Enter an HTTPS address to open a page.', level: 'ready',
  };

  constructor(window, { projectId, plainId, anonymous, profileDirectory, preferencesDirectory, xrayExecutable, configureTestCertificate, trackAlt, leftAltDown, onHardReload, onProxyFailure, onInspection, url, cinema = false, upstream = [] }) {
    this.#window = window;
    this.#cinema = cinema;
    this.#partition = sitePartition(projectId, plainId, anonymous);
    if (clearing.has(this.#partition)) throw new Error('Web is clearing');
    this.#profile = openSiteSession(this.#partition);
    denySitePermissions(this.#profile, contents => this.#cinema && !this.#popup && Boolean(this.cinemaAddress)
      && contents === this.#view?.webContents);
    configureTestCertificate?.(this.#profile);
    this.#local = new SiteProfileState(this.#profile, preferencesDirectory);
    this.#xrayExecutable = xrayExecutable;
    this.#upstream = upstream.filter(hop => hop.required);
    if (this.#local.proxyRequired || this.#upstream.length) this.#route = null;
    this.#fixture = Boolean(configureTestCertificate);
    this.#onInspection = onInspection;
    guardSiteNetwork(this.#profile, () => this.#route, !cinema, details => {
      if (details.resourceType === 'mainFrame') return this.#check(details.url);
      if (details.url.startsWith('data:') || details.url.startsWith('blob:https:')) return true;
      return this.#inspect(details.url.replace(/^wss:/, 'https:')).level !== 'red';
    });
    this.#muted = this.#local.settings.muted === true;
    this.#trackAlt = trackAlt;
    this.#leftAltDown = leftAltDown;
    this.#onHardReload = onHardReload;
    this.#onProxyFailure = onProxyFailure;
    this.#downloads = new SiteDownloads(this.#profile, profileDirectory, () => this.#emit());
    window.on('resize', this.#layout);
    this.#ready = (async () => {
      if (this.#route === null) {
        await this.#profile.setProxy(blockedProxy);
        await this.#profile.closeAllConnections();
      }
      await this.#local.restore();
      if (this.#closed) { this.#local.stop(); return; }
      this.#muted = this.#local.settings.muted === true;
      this.#syncAudio();
      if (this.#local.proxyRequired && !this.#local.proxy || this.#upstream.some(hop => !hop.link)) {
        this.#proxy = 'error';
        this.#report('error', 'The saved VLESS link could not be read. Set it again or disconnect.');
      } else if (this.#local.proxy || this.#upstream.length) {
        await this.#configureProxy(this.#local.proxy ?? null, false);
      } else {
        await this.#profile.setProxy({ mode: 'system' });
      }
    })().catch(() => {
      if (this.#route === null) this.#proxy = 'error';
      this.#report('error', 'The Web profile could not be fully restored.');
    });
    if (url) {
      const report = this.#inspect(url);
      if (report.level === 'green') this.#state.address = report.address;
      void this.navigate(url);
    }
  }

  #emit() {
    if (this.#closed || !this.#controls) return;
    const contents = this.#view?.webContents;
    const history = contents?.navigationHistory;
    this.#controls.update({
      ...this.#state,
      publicUrl: this.#pending || this.#inspection?.privatePath ? null : publicSiteUrl(this.#inspection?.sensitive
        ? this.#state.address.split(/[?#]/)[0] : this.#state.address),
      inspection: this.#inspection,
      confirmation: this.#pending?.id,
      pendingAddress: this.#pending?.address,
      muted: this.#muted,
      proxy: this.#proxy,
      canBack: history?.canGoBack() ?? false,
      canForward: history?.canGoForward() ?? false,
      hasPage: Boolean(this.#view),
      cinemaFullscreen: this.#cinemaFullscreen,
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
    const x = box && (this.#cinemaFullscreen ? 0 : Math.max(0, box.x));
    const y = box && (this.#cinemaFullscreen ? 0 : Math.max(0, box.y));
    const viewWidth = box && (this.#cinemaFullscreen && !this.#cinemaChat ? width : Math.min(width - x, box.width));
    const viewHeight = box && (this.#cinemaFullscreen ? height : Math.min(height - y, box.height));
    this.#syncAudio();
    if (!this.#controls || !box || viewWidth < 1 || viewHeight < 1) {
      this.#view.setVisible(false);
      this.#clearForeground();
      this.#hideCinemaNotice();
      return;
    }
    this.#view.setBounds({ x, y, width: viewWidth, height: viewHeight });
    this.#view.setVisible(true);
    if (this.#notice) {
      const { width, height } = this.#notice.getBounds();
      this.#notice.setBounds({ x: x + Math.max(0, viewWidth - width - 12),
        y: y + Math.max(0, viewHeight - height - 12), width, height });
    }
  };

  get agentStatus() {
    return { proxy: this.#proxy, level: this.#state.level, muted: this.#muted, fullscreen: this.#cinemaFullscreen,
      pendingApproval: Boolean(this.#pending), hasPage: Boolean(this.#view), download: this.#downloads?.state?.phase };
  }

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

  async controlCinema(action) {
    const view = this.#view;
    if (!this.cinemaAddress || !view || this.#popup) return false;
    const controlled = await controlCinemaPlayer(view.webContents, action);
    if (this.#view !== view || !controlled) return false;
    if (this.#cinemaFullscreen) view.webContents.focus();
    return true;
  }

  async expandCinema() {
    const view = this.#view;
    const controls = this.#controls;
    if (!this.cinemaAddress || !view || !controls || this.#popup) return false;
    await controlCinemaPlayer(view.webContents, 'fullscreen').catch(() => false);
    if (view !== this.#view || controls !== this.#controls || !this.cinemaAddress) return false;
    this.#setCinemaFullscreen(true);
    view.webContents.focus();
    return true;
  }

  showCinemaNotice(png) {
    if (!this.#cinemaFullscreen || !this.cinemaAddress || typeof png !== 'string' || png.length > 65_536 ||
        !png.startsWith('data:image/png;base64,')) return;
    const image = nativeImage.createFromDataURL(png);
    const { width, height } = image.getSize();
    if (!width || width > 480 || height !== 28) return;
    this.#hideCinemaNotice();
    const notice = new ImageView();
    this.#notice = notice;
    notice.setImage(image);
    notice.setBounds({ x: 0, y: 0, width, height });
    this.#window.contentView.addChildView(notice);
    this.#layout();
    this.#noticeTimer = setTimeout(() => this.#hideCinemaNotice(), 1900);
  }

  #hideCinemaNotice() {
    clearTimeout(this.#noticeTimer);
    if (this.#notice && !this.#window.isDestroyed()) this.#window.contentView.removeChildView(this.#notice);
    this.#notice = undefined;
  }

  async setForeground(rectangles) {
    this.#clearForeground();
    if (!this.#controls || this.#cinemaFullscreen || !this.#view?.getVisible() || !rectangles.length) return;
    const view = this.#view;
    const region = view.getBounds();
    const clip = rectangles.flatMap(box => {
      const x = Math.max(box.x, region.x);
      const y = Math.max(box.y, region.y);
      const right = Math.min(box.x + box.width, region.x + region.width);
      const bottom = Math.min(box.y + box.height, region.y + region.height);
      return right > x && bottom > y ? [{ x, y, width: right - x, height: bottom - y }] : [];
    });
    if (!clip.length) return;
    const generation = this.#foregroundGeneration;
    const frame = await this.#window.webContents.capturePage(undefined, { stayHidden: true }).catch(() => null);
    if (!frame || frame.isEmpty() || generation !== this.#foregroundGeneration || view !== this.#view ||
        this.#window.isDestroyed() || !view.getVisible()) return;
    const size = frame.getSize();
    const bounds = this.#window.getContentBounds();
    const scaleX = size.width / bounds.width;
    const scaleY = size.height / bounds.height;
    for (const box of clip) {
      const x = Math.floor(box.x * scaleX);
      const y = Math.floor(box.y * scaleY);
      const width = Math.min(size.width, Math.ceil((box.x + box.width) * scaleX)) - x;
      const height = Math.min(size.height, Math.ceil((box.y + box.height) * scaleY)) - y;
      if (width < 1 || height < 1) continue;
      const layer = new ImageView();
      layer.setImage(frame.crop({ x, y, width, height }).resize({ width: box.width, height: box.height }));
      layer.setBounds(box);
      this.#window.contentView.addChildView(layer);
      this.#foreground.push(layer);
    }
  }

  #clearForeground() {
    this.#foregroundGeneration++;
    if (!this.#window.isDestroyed()) {
      for (const view of this.#foreground) this.#window.contentView.removeChildView(view);
    }
    this.#foreground = [];
  }

  focusCinema(journal) {
    if (!this.#cinema || !this.#view?.getVisible()) return;
    const contents = journal ? this.#window.webContents : this.#view.webContents;
    contents.focus();
  }

  attach(controls) {
    if (this.#cinema && !this.#controls) this.#window.on('leave-full-screen', this.#windowLeftFullscreen);
    this.#controls = controls;
    this.#downloads.acceptFrom(this.#view?.webContents);
    this.#layout();
    this.#emit();
  }

  detach() {
    if (this.#cinema) this.#window.off('leave-full-screen', this.#windowLeftFullscreen);
    this.#controls = undefined;
    this.#approved = undefined;
    this.leaveCinemaFullscreen();
    this.#bounds = undefined;
    this.#cinemaChat = false;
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

  async #previewFetch(address, signal) {
    const expected = this.#route;
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (this.#inspect(address).level !== 'green' || expected === null || this.#closed || this.#route !== expected ||
          (expected !== undefined && await this.#profile.resolveProxy(address) !== expected)) return null;
      const response = await this.#profile.fetch(address, { credentials: 'omit', redirect: 'manual', signal });
      if (response.status < 300 || response.status >= 400) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) return null;
      address = new URL(location, address).href;
    }
    return null;
  }

  async #previewBytes(response, limit, prefix = false) {
    if (!response?.ok || !response.body) { await response?.body?.cancel(); return null; }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return Buffer.concat(chunks, size);
        if (size + value.byteLength >= limit) {
          if (!prefix) return null;
          const piece = value.subarray(0, limit - size);
          chunks.push(Buffer.from(piece));
          return Buffer.concat(chunks, limit);
        }
        chunks.push(Buffer.from(value));
        size += value.byteLength;
      }
    } finally { await reader.cancel().catch(() => {}); }
  }

  async #metadataPreview(address) {
    const url = new URL(address);
    const signal = AbortSignal.timeout(1600);
    let picture;
    let title = '';
    const youtube = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname);
    const video = youtube && (url.hostname === 'youtu.be' ? url.pathname.slice(1)
      : url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)$/.exec(url.pathname)?.[1]);
    if (video && /^[a-zA-Z0-9_-]{11}$/.test(video)) picture = 'https://i.ytimg.com/vi/' + video + '/mqdefault.jpg';
    else {
      const document = await this.#previewFetch(address, signal);
      if (!document?.headers.get('content-type')?.toLowerCase().includes('text/html')) {
        await document?.body?.cancel();
        return null;
      }
      const bytes = await this.#previewBytes(document, 96 * 1024, true);
      if (!bytes) return null;
      const head = bytes.toString('utf8').split(/<\/head\s*>/i, 1)[0];
      const entities = text => text.replace(/&(?:amp|quot|apos|lt|gt);/g, code =>
        ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' })[code]);
      const fields = new Map();
      for (const tag of head.matchAll(/<meta\s[^>]{1,4096}>/gi)) {
        const attrs = new Map([...tag[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)]
          .map(match => [match[1].toLowerCase(), entities(match[2] ?? match[3] ?? match[4])]));
        const name = (attrs.get('property') ?? attrs.get('name'))?.toLowerCase();
        if (name && attrs.get('content') && !fields.has(name)) fields.set(name, attrs.get('content'));
      }
      picture = fields.get('og:image:secure_url') ?? fields.get('og:image') ?? fields.get('twitter:image');
      title = siteReference(address, fields.get('og:title') ?? entities(/<title[^>]*>([^<]{1,400})<\/title>/i.exec(head)?.[1] ?? ''))?.title ?? '';
      if (picture) picture = new URL(picture, document.url || address).href;
    }
    if (!picture) return null;
    const response = await this.#previewFetch(picture, signal);
    const type = response?.headers.get('content-type')?.split(';')[0].toLowerCase();
    if (!type || !['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      await response?.body?.cancel();
      return null;
    }
    const image = await this.#previewBytes(response, 3 * 1024 * 1024);
    return image?.length && !this.#closed ? { image: 'data:' + type + ';base64,' + image.toString('base64'), title } : null;
  }

  refreshPolicy() {
    this.#approved = undefined;
    const address = this.#pending?.address ?? this.#state.address;
    this.#pending = undefined;
    if (address && !this.#check(address)) {
      this.#closePopup();
      this.#removeView();
    }
  }

  #inspect(address) {
    return inspectLink(address, { fixture: this.#fixture, unicode: domainToUnicode });
  }

  #check(address) {
    const report = this.#inspect(address);
    if (report.level === 'green' || (report.level === 'yellow' && report.address === this.#approved)) return true;
    if (this.#pending?.address === address) return false;
    this.#approved = undefined;
    this.#inspection = report;
    this.#pending = { id: randomUUID(), address };
    this.#onInspection?.(report.level);
    this.leaveCinemaFullscreen();
    this.#report(report.level === 'red' ? 'error' : 'ready', report.level === 'red'
      ? report.scheme !== 'https:' ? externalError : 'Navigation blocked.' : 'Confirm before opening.');
    return false;
  }

  decide(id, open) {
    const pending = this.#pending;
    if (!pending || pending.id !== id || !this.#controls || this.#route === null || this.#closed) return false;
    if (open && this.#inspection?.level !== 'yellow') return false;
    if (open && this.#proxy === 'connecting') return false;
    this.#pending = undefined;
    if (!open) {
      this.#inspection = undefined;
      this.#report('ready', 'Navigation canceled.');
      return true;
    }
    this.#approved = this.#inspection.address;
    void this.#load(pending.address);
    return true;
  }

  async snapshot(address) {
    await this.#ready;
    if (this.#closed || this.#proxy === 'error' || this.#proxy === 'connecting' || this.#inspect(address).level !== 'green') return null;
    const metadata = await this.#metadataPreview(address).catch(() => null);
    if (metadata || this.#closed) return metadata;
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
      await Promise.race([loading, documentReady.then(() => delay(80))]);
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
    const enabled = link !== null || this.#upstream.length > 0;
    this.#route = null;
    this.#proxy = 'connecting';
    this.#approved = undefined;
    if (save) {
      this.#pending = undefined;
      this.#inspection = undefined;
    }
    this.#candidate = undefined;
    this.#closePopup();
    this.#removeView();
    this.#emit();
    this.#proxyAbort?.abort();
    const operation = new AbortController();
    this.#proxyAbort = operation;
    try {
      if (save && link !== null) {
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
        if (this.#upstream.some(hop => !hop.link)) throw new Error('The saved VLESS link could not be read.');
        this.#tunnel = await startVless(this.#xrayExecutable, link, operation.signal, () => {
          this.#route = null;
          operation.abort();
          void this.#profile.setProxy(blockedProxy).catch(() => {});
          void this.#profile.closeAllConnections().catch(() => {});
          this.#candidate = undefined;
          this.#closePopup();
          this.#removeView();
          this.#proxy = 'error';
          this.#onProxyFailure?.();
          this.#report('error', 'Xray stopped. Web access is blocked. Reconnect VLESS or disconnect it explicitly.');
        }, this.#upstream.map(hop => hop.link));
        const { proxyRules, resolved } = this.#tunnel;
        await this.#profile.setProxy({ ...blockedProxy, proxyRules });
        if (await this.#profile.resolveProxy('https://127.0.0.1/') !== resolved) {
          throw new Error('The browser did not apply the Web proxy.');
        }
      }
      operation.signal.throwIfAborted();
      if (save && link === null) this.#local.save({ proxy: null });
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

  #setCinemaFullscreen(active) {
    if (this.#cinemaFullscreen === active) return;
    this.#cinemaFullscreen = active;
    this.#clearForeground();
    if (active && !this.#window.isFullScreen()) {
      this.#ownsCinemaFullscreen = true;
      this.#window.setFullScreen(true);
    } else if (!active) {
      this.#hideCinemaNotice();
      if (this.#ownsCinemaFullscreen) {
        this.#ownsCinemaFullscreen = false;
        if (!this.#window.isDestroyed()) this.#window.setFullScreen(false);
      }
    }
    this.#layout();
    this.#emit();
  }

  #windowLeftFullscreen = () => {
    this.#ownsCinemaFullscreen = false;
    this.leaveCinemaFullscreen();
  };

  leaveCinemaFullscreen() {
    if (!this.#cinemaFullscreen) return;
    this.#setCinemaFullscreen(false);
    const contents = this.#view?.webContents;
    if (contents && !contents.isDestroyed()) {
      void contents.executeJavaScript('if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});').catch(() => {});
    }
  }

  setBounds(bounds, cinemaChat = false) {
    if (!bounds) this.leaveCinemaFullscreen();
    this.#bounds = bounds;
    this.#cinemaChat = cinemaChat;
    this.#layout();
  }

  #report(level, status) {
    this.#state = { ...this.#state, level, status };
    this.#emit();
  }

  #protect(contents, popup) {
    const check = event => {
      if (!event.isMainFrame && event.url === 'about:blank') return;
      if (event.isMainFrame ? this.#check(event.url) : this.#inspect(event.url).level !== 'red') return;
      event.preventDefault();
      if (event.isMainFrame && !this.#pending) this.#report('error', externalError);
    };
    contents.on('will-frame-navigate', check);
    contents.on('will-redirect', check);
    contents.setWindowOpenHandler(({ url }) => {
      const candidate = this.#check(url) && allowedSiteUrl(url);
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
    this.#window.contentView.addChildView(view);
    this.#protect(contents, false);
    this.#downloads.acceptFrom(this.#controls ? contents : undefined);
    contents.on('enter-html-full-screen', () => {
      htmlFullscreen = true;
      if (this.#cinema && active() && this.#controls && this.cinemaAddress) this.#setCinemaFullscreen(true);
    });
    contents.on('leave-html-full-screen', () => {
      htmlFullscreen = false;
      if (this.#cinema && active()) this.#setCinemaFullscreen(false);
    });
    contents.on('before-input-event', (event, input) => {
      this.#trackAlt(input);
      if (active() && view.getVisible() && !this.#popup && input.type === 'keyDown' && input.control &&
          !input.alt && !input.meta && !input.isComposing &&
          (input.code === 'KeyR' || input.key.toLowerCase() === 'г')) {
        event.preventDefault();
        if (!input.isAutoRepeat) this.history(input.shift ? 'hard-reload' : 'reload');
        return;
      }
      const cinemaTab = input.key === 'Tab' && !input.shift;
      const cinemaCompose = input.control && input.code === 'KeyJ' && input.shift;
      if (this.#cinema && active() && view.getVisible() && !this.#popup && this.#controls?.onCinemaShortcut &&
          input.type === 'keyDown' && !input.alt && !input.meta && !input.isComposing && (cinemaTab || cinemaCompose)) {
        event.preventDefault();
        if (!input.isAutoRepeat) {
          this.#controls.onCinemaShortcut(cinemaCompose ? 'compose' : input.control ? 'capture' : 'toggle');
        }
        return;
      }
      if (!active() || !view.getVisible() || this.#popup ||
        input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat || input.isComposing ||
        input.control || input.alt || input.shift || input.meta) return;
      if (this.#cinemaFullscreen) {
        event.preventDefault();
        this.leaveCinemaFullscreen();
        return;
      }
      if (htmlFullscreen) return;
      event.preventDefault();
      this.#controls?.onEscape();
    });
    let lastBackWheel = -Infinity;
    contents.ipc.on('forge:site:wheel-input', (event, observedLeftAlt) => {
      if (!active() || !view.getVisible() || this.#popup || htmlFullscreen || this.#cinemaFullscreen || event.senderFrame !== contents.mainFrame ||
        (observedLeftAlt !== true && !this.#leftAltDown())) return;
      const now = performance.now();
      if (now - lastBackWheel >= 160) this.#controls?.onWheelBack();
      lastBackWheel = now;
    });
    contents.on('did-start-navigation', event => {
      if (!active() || !event.isMainFrame || event.isSameDocument) return;
      this.leaveCinemaFullscreen();
      this.#candidate = undefined;
      this.#report('loading', 'Loading page…');
    });
    contents.on('did-navigate', (_event, address, code) => {
      if (!active() || !allowedSiteUrl(address) || this.#pending) return;
      this.#inspection = this.#inspect(address);
      this.#approved = undefined;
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
      if (!active() || !isMainFrame || code === -3 || this.#pending) return;
      const proxyFailed = this.#proxy === 'on' && !description.startsWith('ERR_CERT_');
      if (proxyFailed) this.#onProxyFailure?.();
      this.#report('error', proxyFailed ? 'The VLESS route could not load this page. Web access remains restricted to the proxy.'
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

  async navigate(address, sourceApproved = false) {
    if (sourceApproved) await this.#ready;
    if (this.#closed || this.#clearing) return;
    if (this.#proxy === 'error' || this.#proxy === 'connecting' && !sourceApproved) return;
    this.#approved = sourceApproved ? address : undefined;
    this.#pending = undefined;
    const request = this.#inspection = this.#inspect(address);
    if (!this.#check(address)) return;
    this.#onInspection?.(request.level);
    await this.#ready;
    if (this.#inspection !== request) return;
    if (this.#closed || this.#clearing || this.#proxy === 'error' || this.#proxy === 'connecting') return;
    void this.#load(address);
  }

  #load(address) {
    if (this.#route === null || !this.#check(address)) return;
    this.#inspection = this.#inspect(address);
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
    const index = history.getActiveIndex() + (action === 'back' ? -1 : action === 'forward' ? 1 : 0);
    const address = history.getEntryAtIndex(index)?.url;
    if (address && !this.#check(address)) return;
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
    this.leaveCinemaFullscreen();
    this.#clearForeground();
    this.#view = undefined;
    this.#downloads.acceptFrom(undefined);
    if (!this.#window.isDestroyed()) this.#window.contentView.removeChildView(view);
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
    if (this.#cinema) this.#window.off('leave-full-screen', this.#windowLeftFullscreen);
    this.#downloads.close();
    this.#closePopup();
    this.#removeView();
    return saved;
  }
}
