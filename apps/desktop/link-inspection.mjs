import { BrowserWindow, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { localReport, record, step } from './link-report.mjs';
import { pageJournal } from './link-network.mjs';
import { mergePage, pageEvidence, watchChanges } from './link-page.mjs';
export { localReport, publicReport } from './link-report.mjs';
import { setTimeout as wait } from 'node:timers/promises';
import { clearSiteSession, denySitePermissions, guardSiteNetwork, siteViewOptions } from './site-policy.mjs';
import { startVless } from './site-vless.mjs';

const duration = 12000;
const blockedProxy = { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1', proxyBypassRules: '<-loopback>' };
export async function inspectPage(raw, { signal, upstream, xrayExecutable, fixture, configureCertificate, onProgress, expected, initial }) {
  const report = initial ?? localReport(raw, { fixture, expected });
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
  const started = performance.now();
  const journal = pageJournal(profile, report, { fixture, signal: controller.signal, started, expected });
  let interrupted = false;
  try {
    signal.throwIfAborted();
    denySitePermissions(profile);
    configureCertificate?.(profile);
    guardSiteNetwork(profile, () => route, true, journal.allow, journal.decision);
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
      journal.update(details, 'response');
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
    if (upstream.length && !fixture) {
      step(report, 'route', 'blocked', 0, 0, 'route_unverified');
      record(report, 'Network', 'The protected route cannot verify the final destination. The visit was stopped.', 'high', 'red', 'route_unverified');
      return report;
    }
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
    contents.on('did-navigate', (_event, url) => journal.commit(url));
    controller.signal.addEventListener('abort', () => browser?.destroy(), { once: true });
    onProgress('Reading page', .3);
    await Promise.race([contents.loadURL(report.address), loaded.promise]);
    const ready = performance.now();
    for (const at of [0, 950, 3000]) {
      await wait(Math.max(0, at - (performance.now() - ready)), undefined, { signal: controller.signal });
      onProgress('Checking forms and requests', .5 + at / 10000);
      const sample = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: '(' + watchChanges.toString() + ')(); (' + pageEvidence.toString() + ')()' }]);
      mergePage(report, sample, Math.round(performance.now() - ready));
    }
    const image = await contents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (!image.isEmpty()) {
      report.image = image.resize({ width: 640 }).toDataURL();
      report.capture = image.toPNG();
    }
    const complete = journal.finish();
    if (!interrupted && complete && !report.flags.length && report.httpStatus >= 200 && report.httpStatus < 400) {
      report.coverage = 'Page';
    }
  } catch {
    if (controller.signal.aborted && !signal.aborted) step(report, 'page', 'partial', report.page?.snapshots.length ?? 0, 0, 'timeout');
    if (!report.findings.some(item => item.level === 'red')) {
      record(report, 'Network', upstream.length ? 'The protected route or page was unavailable.' : 'Page inspection did not finish.', 'high');
    }
  } finally {
    if (!report.networkSummary && !report.steps.some(item => item.stage === 'route')) journal.finish();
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
