export function allowedSiteUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || !/^https:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return null;
    if (url.protocol === 'https:' && url.href.length <= 4096) return url.href;
  } catch {
    return null;
  }
  return null;
}

const privateParameters = new Set([
  'access', 'auth', 'authorization', 'bearer', 'code', 'credential', 'credentials', 'key', 'nonce',
  'passwd', 'password', 'secret', 'session', 'sid', 'sig', 'signature', 'state', 'ticket', 'token',
]);

export function publicSiteUrl(address) {
  const target = allowedSiteUrl(address);
  if (!target) return null;
  const url = new URL(target);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().split(/[^a-z0-9]/).some(part => privateParameters.has(part))) url.searchParams.delete(key);
  }
  return url.href;
}

export function siteReference(address, pageTitle) {
  const https = allowedSiteUrl(address);
  if (!https) return null;
  const url = new URL(https);
  url.hash = '';
  url.search = '';
  const title = Array.from(pageTitle.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()).slice(0, 256).join('');
  return { url: url.href, title: title || url.hostname };
}

export function siteViewOptions(profile, requirePlaybackGesture = true) {
  return {
    webPreferences: {
      session: profile,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      disableDialogs: true,
      disableHtmlFullscreenWindowResize: true,
      ...(requirePlaybackGesture ? { autoplayPolicy: 'document-user-activation-required' } : {}),
    },
  };
}

export function denySitePermissions(profile, fullscreen) {
  const allows = (contents, permission, address) => permission === 'fullscreen' &&
    Boolean(fullscreen?.(contents) && allowedSiteUrl(address || contents.getURL()));
  profile.setPermissionCheckHandler((contents, permission, origin, details) => allows(contents, permission, details?.requestingUrl || origin));
  profile.setPermissionRequestHandler((contents, permission, callback, details) => callback(allows(contents, permission, details?.requestingUrl)));
  profile.setDevicePermissionHandler(() => false);
  profile.setDisplayMediaRequestHandler((_request, callback) => callback(null));
}

export function guardSiteNetwork(profile, route, requirePlaybackGesture = true, permits = () => true, onDecision = () => {}) {
  profile.webRequest.onBeforeRequest((details, respond) => {
    const expected = route();
    let finished = false;
    const finishRequest = (cancel, reason = '') => {
      if (finished) return;
      finished = true;
      try { onDecision(details, cancel, reason); }
      catch { cancel = true; }
      respond({ cancel });
    };
    if (expected === null) return finishRequest(true, 'route_unverified');
    const finish = allowed => {
      if (!allowed) return finishRequest(true, 'policy');
      if (route() !== expected) return finishRequest(true, 'route_unverified');
      if (expected === undefined) return finishRequest(false);
      void profile.resolveProxy(details.url).then(resolved => {
        const changed = route() !== expected || resolved !== expected;
        finishRequest(changed, changed ? 'route_unverified' : '');
      }, () => finishRequest(true, 'route_unverified'));
    };
    try {
      const allowed = permits(details);
      if (typeof allowed === 'boolean') finish(allowed);
      else void allowed.then(finish, () => finishRequest(true, 'policy'));
    } catch {
      finishRequest(true, 'policy');
    }
  });
  profile.webRequest.onHeadersReceived((details, respond) => {
    const proxied = route() !== undefined;
    const document = requirePlaybackGesture && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame');
    if (!proxied && !document) return respond({});
    const headers = { ...details.responseHeaders };
    if (proxied) {
      for (const key of Object.keys(headers)) if (key.toLowerCase() === 'x-dns-prefetch-control') delete headers[key];
      headers['X-DNS-Prefetch-Control'] = ['off'];
    }
    if (document) {
      const key = Object.keys(headers).find(name => name.toLowerCase() === 'permissions-policy') ?? 'Permissions-Policy';
      headers[key] = [...(headers[key] ?? []), 'autoplay=()'];
    }
    respond({ responseHeaders: headers });
  });
}

export async function clearSiteSession(profile) {
  await profile.closeAllConnections();
  await profile.clearData();
  await profile.clearAuthCache();
}
