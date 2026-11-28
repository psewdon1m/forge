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

export function siteViewOptions(profile) {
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
    },
  };
}

export function denySitePermissions(profile) {
  profile.setPermissionCheckHandler(() => false);
  profile.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  profile.setDevicePermissionHandler(() => false);
  profile.setDisplayMediaRequestHandler((_request, callback) => callback(null));
}

export function guardSiteNetwork(profile, route) {
  profile.webRequest.onBeforeRequest((details, respond) => {
    const expected = route();
    if (expected === null) return respond({ cancel: true });
    if (expected === undefined) return respond({ cancel: false });
    void profile.resolveProxy(details.url).then(resolved => {
      respond({ cancel: route() !== expected || resolved !== expected });
    }, () => respond({ cancel: true }));
  });
  profile.webRequest.onHeadersReceived((details, respond) => {
    if (route() === undefined) return respond({});
    const headers = Object.fromEntries(Object.entries(details.responseHeaders ?? {})
      .filter(([key]) => key.toLowerCase() !== 'x-dns-prefetch-control'));
    respond({ responseHeaders: { ...headers, 'X-DNS-Prefetch-Control': ['off'] } });
  });
}

export async function clearSiteSession(profile) {
  await profile.closeAllConnections();
  await profile.clearData();
  await profile.clearAuthCache();
}
