import { getDomain } from 'tldts';

export const wrapperHost = 'prod.outgoing.prod.webservices.mozgcp.net';

export function linkAction(href, wrapper = wrapperHost) {
  const url = new URL(href);
  const target = url.hostname === wrapper && url.protocol === 'https:' && !url.port &&
    !url.username && !url.password && url.pathname.match(/^\/v1\/[a-f0-9]{64}\/(.+)$/);
  let candidate;
  if (target && target[1].length <= 4096) {
    try {
      const inner = new URL(decodeURIComponent(target[1]));
      if (inner.protocol === 'https:' && !inner.username && !inner.password) candidate = inner.href;
    } catch { /* Malformed wrappers stay opaque. */ }
  }
  const file = url.pathname.match(/\.(xpi|crx|exe|msi|dmg|pkg|zip|7z|tar|gz|apk|pdf|deb|rpm|bat|ps1|sh|jar|iso)$/i);
  return {
    host: url.hostname, fileType: file?.[1].toLowerCase(), candidate,
    fragmentPresent: Boolean(url.hash), queryKeys: [...url.searchParams.keys()],
    role: file ? 'file' : url.hostname === 'www.firefox.com' && url.pathname === '/thanks/' ? 'browser'
      : candidate ? 'wrapper' : 'navigation',
  };
}

export function objectFor(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return;
  if (url.hostname === 'addons.mozilla.org') {
    const match = url.pathname.match(/^\/(?:[a-zA-Z0-9-]+\/)?firefox\/addon\/([a-zA-Z0-9_-]{1,96})\/?$/);
    if (match) return { kind: 'addon', name: match[1] };
  }
  if (url.hostname !== 'github.com') return;
  const parts = url.pathname.split('/').slice(1);
  const [owner, repo, route, ref] = parts;
  if (!/^[a-zA-Z0-9-]{1,39}$/.test(owner) || !/^[a-zA-Z0-9_.-]{1,100}$/.test(repo) ||
      ['features', 'orgs', 'settings', 'marketplace', 'topics', 'search', 'login', 'apps', 'users', 'sponsors'].includes(owner.toLowerCase())) return;
  const kind = !route ? 'repository' : ['tree', 'blob', 'releases', 'issues', 'pull'].includes(route) ? route : 'unknown';
  return { kind, name: owner + '/' + repo, ref: route === 'releases' && ref === 'tag' ? parts[4] :
    ['tree', 'blob'].includes(route) ? ref : undefined };
}

export function relation(from, to) {
  const a = new URL(from), b = new URL(to);
  if (a.origin === b.origin) return 'same_origin';
  const site = url => getDomain(url.hostname, { allowPrivateDomains: true });
  if (!site(a) || !site(b)) return 'unknown';
  return a.protocol === b.protocol && site(a) === site(b) ? 'same_site' : 'cross_site';
}

export function compareQr(page, qr) {
  const a = new URL(page), b = new URL(qr);
  const first = objectFor(page), second = objectFor(qr);
  const sameObject = a.origin === b.origin && (first?.kind === 'addon' && second?.kind === 'addon'
    ? first.name === second.name : a.pathname === b.pathname);
  return { sameObject, sameUrl: a.href === b.href, needsReview: !sameObject || !!b.username || !!b.password };
}

export function permissions(metadata) {
  const values = [...new Set([...(metadata.permissions ?? []), ...(metadata.host_permissions ?? [])])];
  const patterns = values.filter(value => value === '<all_urls>' || value.includes('://'));
  return {
    matchPatterns: patterns.length, apiPermissionNames: values.length - patterns.length,
    broadScope: patterns.some(p => p === '<all_urls>' || /^(?:\*|https?):\/\/\*\//.test(p)),
    actualCollection: 'unknown', optional: metadata.optional_permissions ?? [],
    declaredCollection: metadata.data_collection_permissions ?? [],
  };
}

export function comparePackage(page, catalog) {
  const identityConflict = page.fileId != null && catalog.fileId != null && page.fileId !== catalog.fileId;
  const matches = !!page.href && page.href === catalog.fileURL && !identityConflict;
  return { identityConflict, matches, needsReview: identityConflict || !matches, verified: false };
}

export function publicIdMatch(decoded, publicObjectId, sensitiveOriginMatch) {
  const publicObjectMatch = !!publicObjectId && decoded === publicObjectId && !sensitiveOriginMatch;
  return { publicObjectMatch, needsReview: !publicObjectMatch, confirmedDisclosure: false, autoAllow: false };
}

export function classifyCommand({ codeBlock, verificationLure, pasteAndRunInstruction, interceptingOverlay }) {
  const clickFixHigh = !!(verificationLure && pasteAndRunInstruction && interceptingOverlay);
  return { clickFixHigh, commandContext: codeBlock && !clickFixHigh ? 'documentation' : 'instruction', executionAllowed: false };
}

export function formRecipients(documentUrl, formAction, buttonActions, password) {
  const base = new URL(documentUrl);
  const potentialHosts = [...new Set([formAction, ...buttonActions].map(action => new URL(action || documentUrl, base).hostname))];
  return { potentialHosts, flagExternalRecipient: password && potentialHosts.some(h => h !== base.hostname), submissionObserved: false };
}

export function coverageAtLimit(recorded, displayLimit, dropped) {
  const atDisplayLimit = recorded >= displayLimit;
  return { atDisplayLimit, wasTruncated: dropped == null && atDisplayLimit ? 'unknown' : dropped > 0, dropped };
}

export function requestClassification({ sensitiveField, inputMatch, onlySignal, kind, relation: site }) {
  if (inputMatch && site !== 'same_origin') return { meaning: 'possible_secret_reuse', requestDecision: 'block', autoAllow: false };
  if (!sensitiveField && onlySignal === 'long_path' && ['script', 'stylesheet', 'image'].includes(kind)) {
    return { meaning: 'asset_candidate', riskContribution: 'info', autoAllow: false };
  }
  return { meaning: sensitiveField ? 'possible_identifier' : 'unclassified', autoAllow: false };
}

export function secretSources(raw) {
  const url = new URL(raw);
  const entries = [];
  for (const [label, params] of [['query', url.searchParams], ['fragment', new URLSearchParams(url.hash.slice(1))]]) {
    for (const [key, value] of params) {
      if (value.length >= 8 && value.length <= 512 && /token|password|session|secret|auth|signature|^key$|^code$|^sig$/i.test(key)) {
        entries.push({ label, value });
      }
    }
  }
  return entries.slice(0, 16);
}

export function matchSecret(sources, raw) {
  const url = new URL(raw);
  const parts = url.pathname.split('/').map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  for (const source of sources) {
    if ([...url.searchParams.values()].includes(source.value)) return { source: source.label, field: 'query', match: 'exact' };
    if (parts.includes(source.value)) return { source: source.label, field: 'path', match: 'exact' };
  }
}

export function updateTransport(event, stage, details = {}) {
  if (event.blocked) return;
  event.transport = stage;
  if (details.statusCode) event.status = details.statusCode;
  if (details.fromCache != null) event.cached = details.fromCache;
  if (stage === 'failed') event.error = String(details.error ?? '').match(/^net::ERR_[A-Z_0-9]+$/)?.[0] ?? 'unknown';
  if (stage === 'sent') event.sent = true;
  if (stage === 'response' || stage === 'completed') event.responded = true;
}

export function currentResult(started, current) {
  return started === current && started != null;
}

export function consentRequired(operation, grant) {
  return !grant || grant.operation !== operation || grant.expires < Date.now();
}
