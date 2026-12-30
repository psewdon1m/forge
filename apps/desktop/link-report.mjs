import { randomUUID } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { inspectLink } from './link-policy.mjs';

export function localReport(url, options) {
  const report = inspectLink(url, { ...options, unicode: domainToUnicode });
  const row = { ...report, checked: Date.now(), coverage: 'Local', runId: randomUUID(),
    source: options?.source ?? 'manual', flags: [], steps: [] };
  if (report.targetLimit) row.flags.push('address_limit');
  step(row, 'local', report.targetLimit ? 'partial' : 'complete', 1, 0, report.targetLimit ? 'address_limit' : '');
  if (options?.expectedObject && report.object?.name.toLowerCase() !== options.expectedObject.toLowerCase()) {
    record(row, 'Impersonation', 'The repository differs from the expected owner and name.', 'high', 'yellow', 'expected_object');
  }
  return row;
}

export function record(report, category, message, confidence = 'medium', level = 'yellow', code = category.toLowerCase(), eventId = 0) {
  const prior = report.findings.find(item => item.message === message && item.code === code);
  if (prior) {
    if (eventId) prior.events.push(eventId);
  } else {
    report.findings.push({ level, category, confidence, message, code, events: eventId ? [eventId] : [] });
  }
  if (level === 'red' || report.level === 'green') report.level = level;
}

const host = value => typeof value === 'string' && /^[a-zA-Z0-9._:[\]-]{1,255}$/.test(value) ? value : '';
const method = value => ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'].includes(value) ? value : 'OTHER';
const type = value => ['mainFrame', 'subFrame', 'script', 'stylesheet', 'image', 'font', 'media', 'object', 'xhr',
  'ping', 'cspReport', 'webSocket', 'other', 'prefetch', 'worker', 'serviceWorker'].includes(value) ? value : 'other';
const mime = value => /^(?:text|image|application|video|audio|font)\/[a-z0-9.+-]{1,65}$/i.test(value) ? value : '';
const codes = ['invalid', 'scheme', 'credentials', 'private_host', 'blocklist', 'expected_host', 'port', 'shortener',
  'idn', 'nested_encoding', 'path_encoding', 'control', 'parameters', 'redirect', 'disclosure', 'wrapped_target',
  'file_candidate', 'network', 'phishing', 'impersonation', 'deception', 'downloads', 'address', 'asset_candidate',
  'secret_reuse', 'identifier', 'route_unverified', 'expected_object', 'qr_mismatch', 'catalog_mismatch', 'command',
  'download_attempt', 'sensitive_input', 'form_target', 'late_change', 'repository', 'blocked_request', 'timeout', 'reputation'];
export function publicReport(report) {
  const { page, network, redirects, catalog, repository, qr, object } = report;
  const findings = report.findings.map(item => ({
    category: item.category, confidence: item.confidence, level: item.level,
    code: codes.includes(item.code) ? item.code : item.category.toLowerCase(),
    events: item.events ?? [],
  }));
  const detail = {
    runId: report.runId, source: report.source, scheme: report.scheme === 'https:' ? 'https' : report.scheme === 'http:' ? 'http' : '',
    port: Number(report.port) || 0, expected: host(report.expected), finalHost: host(report.finalHost),
    status: report.httpStatus ?? 0, mime: mime(report.mime), sensitive: report.sensitive,
    fragment: !!report.fragment, queryCount: report.queryCount ?? 0, targets: report.targets.map(host).filter(Boolean),
    object: object?.kind ?? '', mismatch: report.matches ?? [], findings,
    file: report.action?.fileType ?? '', blocked: report.networkSummary?.blocked ?? 0,
    coverage: report.steps ?? [], warnings: report.flags ?? [],
    network: (network ?? []).map(item => ({
      id: item.id, request: item.request, hop: item.hop, host: host(item.host), type: type(item.type),
      method: method(item.method), blocked: item.blocked, reason: item.reason, transport: item.transport,
      initiator: item.initiator ?? 'unknown', sent: !!item.sent, responded: !!item.responded,
      status: item.status ?? 0, cached: item.cached ?? null, relation: item.relation, source: item.source ?? '',
      field: item.field ?? '', match: item.match ?? '', elapsed: item.elapsed, error: item.error ?? '',
    })),
    redirects: (redirects ?? []).map(r => ({ id: r.id, host: host(r.host), blocked: r.blocked, committed: r.committed,
      status: r.status ?? 0, kind: r.kind })),
    page: page && {
      forms: page.forms, fields: page.fields, scripts: page.scripts, frames: page.frames, links: page.links,
      passwords: page.passwords, codes: page.codes, downloads: page.downloads, images: page.images,
      actionHosts: page.actionHosts.map(host).filter(Boolean), snapshots: page.snapshots,
      foreignPassword: page.foreignPassword, insecureForm: page.insecureForm, impersonation: page.impersonation,
      command: page.command, scare: page.scare, refresh: page.refresh, unique: page.unique, hosts: page.hosts,
      documentation: !!page.documentation,
      actions: page.actions.map(a => ({ host: host(a.host), role: a.role, file: a.fileType ?? '',
        target: host(a.target), download: a.download, count: a.count, first: a.first })),
    },
    qr: qr && { sameObject: qr.sameObject, sameUrl: qr.sameUrl, count: qr.count, hosts: (qr.hosts ?? []).map(host) },
    catalog: catalog && { matches: catalog.matches, identityConflict: catalog.identityConflict,
      version: /^\d[\d.-]{0,63}$/.test(catalog.version) ? catalog.version : '', fileId: catalog.fileId ?? 0, size: catalog.size ?? 0,
      matchPatterns: catalog.matchPatterns, apiPermissionNames: catalog.apiPermissionNames,
      broadScope: catalog.broadScope, declaredNone: catalog.declaredCollection.includes('none'),
      publicObjectMatch: catalog.publicObjectMatch ?? null },
    repository: repository && { files: repository.files.length, hooks: repository.hooks, commands: repository.commands,
      fork: !!repository.fork, archive: !!repository.archive,
      links: repository.links, codeLinks: repository.codeLinks, partial: repository.partial },
  };
  return { host: host(report.host), level: report.level, coverage: report.coverage, checked: report.checked,
    findings: [...new Set(findings.map(item => item.category + ' - ' + item.confidence))], detail };
}

export function step(report, stage, state, count = 0, omitted = 0, reason = '') {
  report.steps = report.steps.filter(item => item.stage !== stage);
  report.steps.push({ stage, state, count, omitted, reason });
}
