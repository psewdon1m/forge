import { restrictedHost } from './link-policy.mjs';
import { matchSecret, relation, requestClassification, secretSources, updateTransport } from './link-evidence.mjs';
import { localReport, record, step } from './link-report.mjs';

const requestBudget = 80;
const eventBudget = 256;
const redirectBudget = 8;

export function pageJournal(profile, report, { fixture, signal, started, expected }) {
  const pending = new Map();
  const secrets = secretSources(report.address);
  const ids = new Map();
  const network = report.network = [];
  const redirects = report.redirects = [];
  let mainUrl = report.address;
  let attempts = 0, blocked = 0, dropped = 0, hopCount = 0;
  let lastRedirect;
  let interrupted = false;
  const elapsed = () => Math.round(performance.now() - started);
  function register(details) {
    const current = localReport(details.url, { fixture });
    const main = details.resourceType === 'mainFrame';
    const initial = main && mainUrl.split('#')[0] === details.url.split('#')[0] && !network.some(item => item.type === 'mainFrame');
    const previous = pending.get(details.id);
    const request = ids.get(details.id) ?? ids.size + 1;
    if (ids.size < eventBudget) ids.set(details.id, request);
    const event = {
      id: ++attempts, request, hop: previous ? previous.hop + 1 : 0, host: current.host,
      type: details.resourceType, method: details.method, blocked: false, transport: 'pending',
      reason: '', relation: current.host ? relation(mainUrl, details.url) : 'unknown', elapsed: elapsed(),
      initiator: details.referrer ? 'document' : 'unknown',
    };
    if (network.length < eventBudget) {
      network.push(event);
      pending.set(details.id, event);
    } else {
      dropped++;
      interrupted = true;
      return { event, current, main, initial };
    }
    if (main && !initial) {
      hopCount++;
      const redirect = { id: event.id, host: event.host, committed: false, blocked: false,
        kind: lastRedirect ? 'http' : 'navigation', status: lastRedirect?.status ?? 0 };
      lastRedirect = undefined;
      if (redirects.length <= redirectBudget) redirects.push(redirect);
      if (event.host !== new URL(mainUrl).hostname) {
        record(report, 'Redirect', 'Navigation changed hosts.', 'high', 'yellow', 'redirect', event.id);
      }
      if (expected && event.host !== report.expected) {
        report.matches.push('redirect');
        record(report, 'Impersonation', 'A navigation attempt differs from the expected host.', 'high', 'yellow', 'expected_host', event.id);
      }
    }
    if (!current.host) return { event, current, main, initial };
    const matched = matchSecret(secrets, details.url);
    if (matched) Object.assign(event, matched);
    const asset = current.privatePath && /\.[a-z0-9]{1,8}$/i.test(new URL(details.url).pathname);
    const classification = requestClassification({ kind: event.type, relation: event.relation,
      inputMatch: !!matched, sensitiveField: current.sensitive && !asset,
      onlySignal: asset && !new URL(details.url).search && !new URL(details.url).hash ? 'long_path' : '' });
    if (classification.meaning === 'possible_secret_reuse') {
      event.reason = 'secret_reuse';
      record(report, 'Disclosure', 'A request reused a sensitive input value at another origin. See the request stage.',
        'high', 'red', 'secret_reuse', event.id);
    } else if (!main && event.relation !== 'same_origin' && current.sensitive) {
      if (classification.meaning === 'asset_candidate') {
        event.reason = 'asset_candidate';
      } else {
        event.reason = 'identifier';
        record(report, 'Disclosure', 'A request to another origin contains a possible identifier. Its source is unknown.',
          'medium', 'yellow', 'identifier', event.id);
      }
    }
    return { event, current, main, initial };
  }

  async function allow(details) {
    const { event, current, main, initial } = register(details);
    if (signal.aborted) event.reason = 'cancelled';
    else if (attempts > requestBudget) event.reason = 'request_limit';
    else if (hopCount > redirectBudget) event.reason = 'redirect_limit';
    else if (!['GET', 'HEAD'].includes(details.method)) event.reason = 'method';
    else if (['webSocket', 'ping', 'cspReport'].includes(details.resourceType)) event.reason = 'resource';
    else if (current.level === 'red') event.reason = 'blocked_host';
    else if (current.level !== 'green' && !initial) event.reason ||= 'local_warning';
    else if (event.reason === 'secret_reuse') return false;
    else if (!fixture) {
      try {
        const { endpoints } = await profile.resolveHost(current.host, { queryType: 'unspecified' });
        if (!endpoints.length || endpoints.some(({ address }) => restrictedHost(address.includes(':') ? '[' + address + ']' : address))) {
          event.reason = 'private_address';
        }
      } catch { event.reason = 'dns'; }
    }
    if (event.reason) return false;
    if (main) mainUrl = details.url;
    return true;
  }

  function decision(details, cancel, reason) {
    const event = pending.get(details.id);
    if (!cancel) {
      if (event) event.transport = 'allowed';
      return;
    }
    interrupted = true;
    blocked++;
    if (!event || event.transport !== 'pending' || event.id > eventBudget) return;
    event.blocked = true;
    event.transport = 'blocked_pre_send';
    event.reason ||= reason || 'policy';
    if (!event.source && event.reason === 'identifier') event.source = 'unknown';
    const redirect = redirects.find(item => item.id === event.id);
    if (redirect) redirect.blocked = true;
    if (event.type === 'mainFrame' || event.reason === 'blocked_host') {
      record(report, 'Network', 'A destination or redirect was blocked by the inspection policy.', 'high', 'red', 'blocked_request', event.id);
    }
  }

  function update(details, stage) {
    const item = pending.get(details.id);
    if (item) updateTransport(item, stage, details);
  }
  profile.webRequest.onSendHeaders(details => update(details, 'sent'));
  profile.webRequest.onBeforeRedirect(details => {
    update(details, 'redirected');
    if (details.resourceType === 'mainFrame') lastRedirect = { status: details.statusCode };
  });
  profile.webRequest.onCompleted(details => update(details, 'completed'));
  profile.webRequest.onErrorOccurred(details => {
    update(details, 'failed');
    interrupted = true;
  });
  function commit(url) {
    report.finalHost = new URL(url).hostname;
    const redirect = redirects.findLast(item => item.host === report.finalHost && !item.blocked);
    if (redirect) redirect.committed = true;
    if (expected && report.finalHost !== report.expected && !report.matches.includes('final')) {
      report.matches.push('final');
      record(report, 'Impersonation', 'The final document differs from the expected host.', 'high', 'yellow', 'expected_host');
    }
  }
  function finish() {
    if (dropped) report.flags.push('event_limit');
    for (const event of network) {
      if (event.transport === 'pending') {
        event.transport = 'unknown';
        interrupted = true;
      }
      if (event.transport === 'failed') {
        record(report, 'Network', 'A permitted request ended with an error.', 'medium', 'yellow', 'network', event.id);
      }
    }
    const reason = dropped ? 'event_limit' : attempts > requestBudget ? 'request_limit' : interrupted ? 'interrupted' : '';
    step(report, 'network', interrupted ? 'partial' : 'complete', attempts, dropped, reason);
    report.networkSummary = { attempts, blocked, dropped };
    return !interrupted;
  }
  return { allow, decision, update, commit, finish };
}
