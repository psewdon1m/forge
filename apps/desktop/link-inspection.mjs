import { BrowserWindow, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { inspectLink, restrictedHost } from './link-policy.mjs';
import { clearSiteSession, denySitePermissions, guardSiteNetwork, siteViewOptions } from './site-policy.mjs';
import { startVless } from './site-vless.mjs';

const blockedProxy = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' };
const limit = 80;
const duration = 12000;

export function publicReport(report) {
  return {
    host: report.host, level: report.level, coverage: report.coverage, checked: report.checked,
    findings: [...new Set(report.findings.map(({ category, confidence }) => category + ' - ' + confidence))],
  };
}

export function localReport(url, options) {
  const report = inspectLink(url, { ...options, unicode: domainToUnicode });
  return { ...report, checked: Date.now(), coverage: 'Local' };
}

function record(report, category, message, confidence = 'medium', level = 'yellow') {
  if (!report.findings.some(item => item.message === message)) {
    report.findings.push({ level, category, confidence, message });
  }
  if (level === 'red' || report.level === 'green') report.level = level;
}

// Run in a separate world. Only return counts, fixed flags and hostnames.
function pageEvidence() {
  const forms = [...document.forms].slice(0, 100);
  const host = value => {
    try { return new URL(value, document.baseURI).hostname; } catch { return ''; }
  };
  const fields = [...document.querySelectorAll('input')].slice(0, 500);
  const text = (document.body?.innerText ?? '').slice(0, 32000);
  const brands = ['paypal', 'microsoft', 'google', 'apple', 'amazon', 'telegram', 'github'];
  const claimedBrand = brands.find(name => document.title.toLowerCase().includes(name));
  const actionHosts = forms.map(form => host(form.action)).filter(Boolean);
  const passwordForms = forms.filter(form => form.querySelector('input[type=password]'));
  return {
    forms: document.forms.length, fields: fields.length, scripts: document.scripts.length,
    frames: document.querySelectorAll('iframe').length, links: document.links.length,
    passwords: fields.filter(field => field.type === 'password').length,
    codes: fields.filter(field => field.autocomplete === 'one-time-code').length,
    actionHosts: [...new Set(actionHosts)],
    foreignPassword: passwordForms.some(form => host(form.action) !== location.hostname),
    insecureForm: forms.some(form => form.action.startsWith('http:')),
    impersonation: !!claimedBrand && !location.hostname.split('.').includes(claimedBrand) && passwordForms.length > 0,
    command: /(?:paste|run|execute|вставьте|выполните|запустите).{0,70}(?:powershell|terminal|command|команд|win\s*\+\s*r)/i.test(text),
    scare: /(?:your (?:pc|device|computer) is infected|ваш компьютер зараж[её]н|critical security alert)/i.test(text),
    downloads: document.querySelectorAll('a[download]').length,
    refresh: !!document.querySelector('meta[http-equiv="refresh" i]'),
  };
}

function analyzePage(report, page) {
  if (page.foreignPassword || page.insecureForm) {
    record(report, 'Phishing', 'A password form targets a different host or a form uses HTTP.', 'high', 'red');
  } else if (page.passwords || page.codes) {
    record(report, 'Phishing', 'The page requests a password or verification code. Verify the host.', 'low');
  }
  if (page.impersonation) record(report, 'Impersonation', 'A brand in the page title differs from the sign-in domain.');
  if (page.command) record(report, 'Deception', 'The page asks the visitor to run a command.', 'high', 'red');
  if (page.scare) record(report, 'Deception', 'The page displays an infection warning.');
  if (page.refresh) record(report, 'Redirect', 'The page contains an automatic refresh directive.');
  if (page.downloads) record(report, 'Downloads', 'The page has download links.', 'low');
}

export async function inspectPage(raw, { signal, upstream, xrayExecutable, fixture, configureCertificate, onProgress }) {
  const report = localReport(raw, { fixture });
  if (report.level === 'red') return report;
  report.coverage = 'Incomplete';
  report.redirects = [];
  report.network = [];
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, duration);
  const profile = session.fromPartition('forge-inspection-' + randomUUID(), { cache: false });
  let browser, tunnel, route = null;
  let interrupted = false;
  const requests = new Set();
  let mainUrl = report.address;
  const inspect = address => localReport(address, { fixture });
  const allow = async details => {
    if (controller.signal.aborted || route === null) return false;
    const current = inspect(details.url);
    const main = details.resourceType === 'mainFrame';
    const initial = main && details.url === report.address && !report.redirects.length;
    let permitted = current.level !== 'red' && ['GET', 'HEAD'].includes(details.method) &&
      !['webSocket', 'ping', 'cspReport'].includes(details.resourceType);
    if (main && !initial && (current.level !== 'green' || report.redirects.length >= 8)) permitted = false;
    if (!main && current.level !== 'green') permitted = false;
    if (!requests.has(details.id) && requests.size >= limit) permitted = false;
    requests.add(details.id);
    if (permitted && !tunnel && !fixture) {
      try {
        const { endpoints } = await profile.resolveHost(current.host, { queryType: 'unspecified' });
        permitted = endpoints.length > 0 && endpoints.every(({ address }) =>
          !restrictedHost(address.includes(':') ? '[' + address + ']' : address));
      } catch { permitted = false; }
    }
    if (report.network.length < limit) report.network.push({ host: current.host, type: details.resourceType, blocked: !permitted });
    if (main && !initial && report.redirects.length < 9) {
      report.redirects.push({ host: current.host, blocked: !permitted });
      if (current.host !== new URL(mainUrl).hostname) record(report, 'Redirect', 'Navigation changed hosts.', 'high');
    }
    if (main && permitted) mainUrl = details.url;
    if (!permitted) {
      interrupted = true;
      if (main || current.level === 'red') record(report, 'Network', 'A destination or redirect was blocked by the inspection policy.', 'high', 'red');
    }
    if (!main && current.host && current.host !== new URL(mainUrl).hostname && current.sensitive) {
      record(report, 'Disclosure', 'A third-party request contained a possible identifier and was blocked.', 'medium');
    }
    return permitted;
  };
  try {
    signal.throwIfAborted();
    denySitePermissions(profile);
    configureCertificate?.(profile);
    guardSiteNetwork(profile, () => route, true, allow);
    profile.webRequest.onBeforeSendHeaders((details, done) => {
      const headers = { ...details.requestHeaders };
      for (const name of Object.keys(headers)) if (/^(cookie|authorization|referer|origin)$/i.test(name)) delete headers[name];
      done({ requestHeaders: headers });
    });
    profile.on('will-download', (event, item) => {
      event.preventDefault();
      item.cancel();
      interrupted = true;
      record(report, 'Downloads', 'The page started a download. It was stopped.', 'high', 'red');
    });
    profile.webRequest.onResponseStarted(details => {
      if (details.resourceType !== 'mainFrame') return;
      const headers = details.responseHeaders ?? {};
      const header = name => Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]?.[0] ?? '';
      report.httpStatus = details.statusCode;
      report.mime = header('content-type').split(';')[0].slice(0, 80);
      if (/attachment/i.test(header('content-disposition')) || /(?:executable|x-msdownload|x-msi)/i.test(report.mime)) {
        record(report, 'Downloads', 'The server returned a download or executable.', 'high', 'red');
      }
    });
    onProgress('Connecting', .1);
    if (upstream.length) {
      if (upstream.some(item => !item.link)) throw new Error('Proxy unavailable');
      await profile.setProxy(blockedProxy);
      tunnel = await startVless(xrayExecutable, null, controller.signal, () => {
        route = null;
        stop();
        void profile.closeAllConnections();
      }, upstream.map(item => item.link));
      await profile.setProxy({ ...blockedProxy, proxyRules: tunnel.proxyRules });
      route = tunnel.resolved;
      if (await profile.resolveProxy(raw) !== route) throw new Error('Proxy unavailable');
    } else {
      await profile.setProxy({ mode: 'system' });
      route = undefined;
    }
    controller.signal.throwIfAborted();
    browser = new BrowserWindow({ ...siteViewOptions(profile), show: false, width: 1024, height: 640 });
    const contents = browser.webContents;
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.setWindowOpenHandler(() => {
      record(report, 'Deception', 'The page attempted to open a new window.', 'high');
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('login', (event, _details, _auth, done) => { event.preventDefault(); done(); });
    const loaded = Promise.withResolvers();
    contents.once('dom-ready', loaded.resolve);
    controller.signal.addEventListener('abort', () => browser?.destroy(), { once: true });
    onProgress('Reading page', .3);
    await Promise.race([contents.loadURL(report.address), loaded.promise]);
    await wait(950, undefined, { signal: controller.signal });
    onProgress('Checking forms and requests', .75);
    const page = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: '(' + pageEvidence.toString() + ')()' }]);
    analyzePage(report, page);
    report.page = page;
    report.finalHost = new URL(contents.getURL()).hostname;
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (!image.isEmpty()) report.image = image.resize({ width: 640 }).toDataURL();
    if (!interrupted && report.httpStatus >= 200 && report.httpStatus < 400) report.coverage = 'Page';
  } catch {
    if (!report.findings.some(item => item.level === 'red')) {
      record(report, 'Network', upstream.length ? 'The protected route or page was unavailable.' : 'Page inspection did not finish.', 'high');
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    route = null;
    if (browser && !browser.isDestroyed()) browser.destroy();
    tunnel?.close();
    await clearSiteSession(profile).catch(() => {});
  }
  if (report.coverage === 'Incomplete' && report.level === 'green') record(report, 'Network', 'Some requests were blocked or the page did not finish loading.', 'high');
  report.checked = Date.now();
  return report;
}
