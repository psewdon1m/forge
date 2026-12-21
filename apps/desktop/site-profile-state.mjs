import { safeStorage } from 'electron';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const canEncrypt = () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';

function read(file, decode = value => value.toString('utf8')) {
  try { return JSON.parse(decode(readFileSync(file))); }
  catch { return undefined; }
}

function write(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const staging = file + '.tmp';
  try {
    writeFileSync(staging, value, { mode: 0o600 });
    renameSync(staging, file);
  } finally {
    rmSync(staging, { force: true });
  }
}

// Chromium omits session-only cookies when it starts a new browser session.
export class SiteProfileState {
  #profile;
  #preferences;
  #cookies;
  #timer;
  #generation = 0;
  #watching = false;
  #pending = Promise.resolve();
  settings;
  proxy;
  credentialError = false;

  constructor(profile, preferencesDirectory = profile?.storagePath) {
    this.#profile = profile;
    if (!preferencesDirectory) { this.settings = {}; return; }
    this.#preferences = path.join(preferencesDirectory, 'ForgeSite.json');
    if (profile?.storagePath) this.#cookies = path.join(profile.storagePath, 'ForgeSession.bin');
    try {
      this.settings = JSON.parse(readFileSync(this.#preferences, 'utf8'));
      if (!this.settings || typeof this.settings !== 'object' || Array.isArray(this.settings)) throw new Error();
    } catch (error) {
      this.credentialError = error.code !== 'ENOENT';
      this.settings = {};
    }
    if (this.settings.proxy) {
      try {
        if (!canEncrypt()) throw new Error();
        this.proxy = safeStorage.decryptString(Buffer.from(this.settings.proxy, 'base64'));
      } catch { this.credentialError = true; }
    }
  }

  get proxyRequired() {
    return this.credentialError || this.settings.proxyRequired === true || Boolean(this.settings.proxy);
  }

  async restore() {
    if (this.#cookies && canEncrypt()) {
      const saved = read(this.#cookies, value => safeStorage.decryptString(value));
      if (Array.isArray(saved)) {
        const existing = await this.#profile.cookies.get({});
        const cookieKey = cookie => JSON.stringify([cookie.domain, cookie.path, cookie.name]);
        const alreadySet = new Set(existing.map(cookieKey));
        for (const cookie of saved) {
          if (!cookie?.domain || alreadySet.has(cookieKey(cookie))) continue;
          const { name, value, domain, hostOnly, path: requestPath, secure, httpOnly, sameSite } = cookie;
          const url = (secure ? 'https://' : 'http://') + domain.replace(/^\./, '') + '/';
          await this.#profile.cookies.set({ url, name, value, domain: hostOnly ? undefined : domain,
            path: requestPath, secure, httpOnly, sameSite }).catch(() => {});
        }
      }
    }
    this.watch();
  }

  watch() {
    if (!this.#cookies || this.#watching) return;
    this.#watching = true;
    this.#profile.cookies.on('changed', this.#onChange);
  }

  #onChange = () => {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { void this.flush().catch(() => {}); }, 150);
  };

  flush() {
    clearTimeout(this.#timer);
    const generation = this.#generation;
    const saving = this.#pending.then(async () => {
      if (!this.#watching || generation !== this.#generation) return;
      if (canEncrypt()) {
        const current = (await this.#profile.cookies.get({})).filter(cookie => cookie.session);
        if (generation !== this.#generation) return;
        if (current.length) write(this.#cookies, safeStorage.encryptString(JSON.stringify(current)));
        else rmSync(this.#cookies, { force: true });
      }
      await this.#profile.cookies.flushStore();
    });
    this.#pending = saving.catch(() => {});
    return saving;
  }

  async clearJournal() {
    this.stop();
    await this.#pending;
    if (this.#cookies) rmSync(this.#cookies, { force: true });
  }

  async purge() {
    await this.clearJournal();
    if (this.#preferences) rmSync(this.#preferences, { force: true });
  }

  stop() {
    this.#generation++;
    this.#watching = false;
    clearTimeout(this.#timer);
    this.#profile.cookies.off('changed', this.#onChange);
  }

  save(changes) {
    const { proxy = this.proxy, ...preferences } = changes;
    const next = { ...this.settings, ...preferences };
    delete next.engine;
    if (!this.#preferences) {
      this.settings = next;
      this.proxy = proxy;
      return;
    }
    if (Object.hasOwn(changes, 'proxy')) {
      delete next.proxy;
      if (preferences.proxyRequired !== true) delete next.proxyRequired;
      if (proxy) {
        next.proxyRequired = true;
        try {
          if (!canEncrypt()) throw new Error();
          next.proxy = safeStorage.encryptString(proxy).toString('base64');
        } catch {
          // Persist the block even when the credentials cannot be protected.
          write(this.#preferences, JSON.stringify(next));
          this.settings = next;
          this.proxy = undefined;
          this.credentialError = true;
          throw new Error('The operating system could not protect the VLESS credentials.');
        }
      }
    } else if (this.proxyRequired) {
      next.proxyRequired = true;
    }
    write(this.#preferences, JSON.stringify(next));
    this.settings = next;
    this.proxy = proxy;
    if (Object.hasOwn(changes, 'proxy')) this.credentialError = false;
  }
}
