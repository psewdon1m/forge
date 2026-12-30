import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { localReport, publicReport } from '../apps/desktop/link-report.mjs';
import { linkAction, classifyCommand, comparePackage, compareQr, consentRequired, coverageAtLimit,
  currentResult, formRecipients, permissions, publicIdMatch, requestClassification, updateTransport } from '../apps/desktop/link-evidence.mjs';
import { catalogSummary, inspectCatalog, inspectManifest, inspectRepository, readmeLinks } from '../apps/desktop/link-objects.mjs';
import { pageJournal } from '../apps/desktop/link-network.mjs';
import { mergePage } from '../apps/desktop/link-page.mjs';

const fixture = process.env.FORGE_LINK_CASES;
const cases = fixture && JSON.parse(readFileSync(fixture, 'utf8'));
function check(actual, expected) {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    for (const [key, value] of Object.entries(expected)) check(actual[key], value);
  } else assert.deepEqual(actual, expected);
}

function journal(raw, expected) {
  const callbacks = {};
  const profile = { webRequest: new Proxy({}, { get: (_, name) => callback => { callbacks[name] = callback; } }) };
  const report = localReport(raw, { expected });
  const session = pageJournal(profile, report, { fixture: true, signal: new AbortController().signal, started: performance.now(), expected });
  return { session, callbacks, report };
}

test('secret reuse is linked to a blocked event, while version-like resources retain their original policy', async () => {
  const token = 'synthetic-private-value';
  const { session, report } = journal('https://a.example/?token=' + token);
  const request = { id: 1, resourceType: 'script', method: 'GET', url: 'https://b.example/a.js?value=' + token };
  assert.equal(await session.allow(request), false);
  session.decision(request, true, 'policy');
  assert.equal(report.network[0].transport, 'blocked_pre_send');
  assert.equal(report.network[0].reason, 'secret_reuse');
  assert.deepEqual(report.findings.find(item => item.code === 'secret_reuse').events, [1]);
  assert(!JSON.stringify(publicReport(report)).includes(token));
  assert.equal(requestClassification({ kind: 'script', onlySignal: 'long_path' }).autoAllow, false);
});

test('network counts continue beyond 80 and retain a reason for each recorded decision', async () => {
  const { session, report } = journal('https://a.example/');
  for (let id = 1; id <= 270; id++) {
    const request = { id, resourceType: 'image', method: 'GET', url: 'https://a.example/' + id };
    session.decision(request, !await session.allow(request), 'policy');
  }
  session.finish();
  assert.deepEqual(report.networkSummary, { attempts: 270, blocked: 190, dropped: 14 });
  assert(report.network.slice(80).every(event => event.reason === 'request_limit'));
});

test('catalog reads only a public slug and keeps object IDs separate from private address fields', async () => {
  const report = localReport('https://addons.mozilla.org/en-US/firefox/addon/example/?utm_source=private-marker');
  const fileURL = 'https://addons.mozilla.org/firefox/downloads/file/101/sample.xpi';
  report.page = { actions: [{ ...linkAction(fileURL), href: fileURL }] };
  const paths = [];
  await inspectCatalog(report, async path => {
    paths.push(path);
    return { slug: 'example', current_version: { version: '1.0', file: { id: 101, url: fileURL, permissions: ['tabs', '<all_urls>'] } } };
  });
  assert.deepEqual(paths, ['/api/v5/addons/addon/example/']);
  assert.equal(report.catalog.matches, true);
  assert.equal(report.catalog.broadScope, true);
  assert.equal(report.catalog.actualCollection, 'unknown');
});

test('README distinguishes code-only references and ignores duplicate destinations', () => {
  const text = ['[home](https://example.org/)', '~~~sh', 'echo https://example.org/ https://example.org/code', '~~~'].join('\n');
  assert.deepEqual(readmeLinks(text), { links: 2, codeLinks: 1 });
});

test('repository uses pinned blobs and reports declared hooks without executing them', async () => {
  const report = localReport('https://github.com/example/repo');
  const content = Buffer.from(JSON.stringify({ hooks: { SessionStart: [{ type: 'command' }] } }));
  const hash = createHash('sha1').update('blob ' + content.length + '\0').update(content).digest('hex');
  const tree = 'a'.repeat(40), commit = 'b'.repeat(40);
  const base = '/repos/example/repo';
  const fixtures = new Map([
    [base, { full_name: 'example/repo', default_branch: 'main', private: false }],
    [base + '/commits/main', { sha: commit, commit: { tree: { sha: tree } } }],
    [base + '/git/trees/' + tree + '?recursive=1', { truncated: true, tree: [
      { type: 'blob', mode: '100644', path: 'hooks/hooks.json', sha: hash, size: content.length },
      { type: 'blob', mode: '120000', path: 'README.md', sha: hash, size: content.length },
    ] }],
    [base + '/git/blobs/' + hash, { encoding: 'base64', content: content.toString('base64') }],
  ]);
  await inspectRepository(report, path => fixtures.get(path));
  assert.equal(report.repository.revision, commit);
  assert.equal(report.repository.hooks, 1);
  assert.equal(report.repository.partial, true);
  assert.equal(report.repository.files.length, 1);
  assert(!JSON.stringify(publicReport(report)).includes('example/repo'));
});

if (cases) {
  assert.equal(cases.schema, 'forge.link-inspection.cases/2');
  test('G01 · visible network entries, unknown request identities and disclosure attribution', () => {
    const { input, expect } = cases.observed;
    const byType = {};
    const hosts = new Set();
    let visibleAllowed = 0, visibleBlocked = 0;
    for (const [index, host, type, decision] of input.rows) {
      assert.equal(index, visibleAllowed + visibleBlocked + 1);
      hosts.add(host);
      byType[type] ??= { Allowed: 0, Blocked: 0 };
      byType[type][decision]++;
      if (decision === 'Allowed') visibleAllowed++;
      else visibleBlocked++;
    }
    check({ rowCount: input.rows.length, visibleAllowed, visibleBlocked, visibleHosts: hosts.size, byType,
      coverageInferred: visibleBlocked ? 'incomplete' : 'unknown', logAtDisplayLimit: input.rows.length >= 80,
      requestsBeyondLimit: 'unknown', distinctRequestIds: null, disclosureRowCount: null, issuerOfIdentifier: 'unknown',
      transferEvidence: 'unknown', explicitlyConfirmedLeaks: 0 }, expect);
  });

  test('M01 · distinct actions, wrapper destinations, catalog identity, QR and permissions', () => {
    const { input, expect } = cases.observedMozilla;
    const { dom, metadata, qr, wrappedLinks, descriptions } = input;
    const actions = [dom.cta, dom.downloadHref].map(href => ({ ...linkAction(href), href }));
    assert.deepEqual(actions.map(a => a.role), ['browser', 'file']);
    const catalog = catalogSummary(metadata, actions);
    const targets = wrappedLinks.map(({ href }) => linkAction(href).candidate);
    const compare = compareQr(input.target, qr.target);
    const refs = Object.values(descriptions.localeRefs);
    const sum = i => dom.hosts.reduce((total, row) => total + row[i], 0);
    const distinct = values => new Set(values).size;
    check({ anchors: sum(1), uniqueHrefs: sum(2), directHosts: dom.hosts.length,
      externalToExactHost: sum(1) - dom.hosts.find(row => row[0] === new URL(input.target).host)[1],
      linksWithOnlyFragmentUTM: dom.fragmentExamples.filter(href => !linkAction(href).queryKeys.length && new URL(href).hash.includes('utm_')).length,
      fileCandidatesInDownloadExample: actions.filter(a => a.fileType).length, fileHrefMatchesMetadata: catalog.matches,
      fileBytesVerified: false, packageSignatureVerified: false, wrappedOccurrences: wrappedLinks.length,
      distinctWrappedHrefs: distinct(wrappedLinks.map(item => item.href)), distinctCandidateURLs: distinct(targets),
      distinctCandidateHosts: distinct(targets.map(url => new URL(url).host)), confirmedWrapperRedirects: null,
      ctaGuidMatches: catalog.publicObjectMatch, qrSameObject: compare.sameObject, qrSameURL: compare.sameUrl,
      permissionEntries: metadata.permissions.length, apiPermissionNames: catalog.apiPermissionNames,
      matchPatterns: catalog.matchPatterns, descriptionLocales: refs.length, descriptionOccurrences: refs.flat().length,
      descriptionUniqueTargets: distinct(refs.flat().map(key => descriptions.destinations[key])),
      versionEntries: input.versionsShown.length, forgeNetwork: null, forgeVerdict: null }, expect);
  });

  const stages = {
    local(input) {
      const row = localReport(input.url);
      return { candidateHosts: row.targets, committedHosts: [], sensitive: row.sensitive, providerCalls: 0,
        networkCalls: 0, persistentUrl: JSON.stringify(publicReport(row)).includes(input.url) };
    },
    context(input) {
      if (input.mode === 'manual') {
        const attachToCurrent = currentResult(input.startedRevision, input.currentRevision);
        return { attachToCurrent, resultState: attachToCurrent ? 'current' : 'stale' };
      }
      const { report, session } = journal('https://' + input.inputHost, input.expectedHost);
      session.commit('https://' + input.finalHost);
      return { expectedMismatchAt: report.matches, retainLocalFinding: report.findings.some(item => item.code === 'expected_host') };
    },
    consent(input) {
      const missing = !input.grants.includes(input.operation) && consentRequired(input.operation);
      return { state: missing ? 'consent_required' : 'allowed', networkCalls: 0, providerCalls: 0 };
    },
    network(input) {
      const event = { status: null };
      if (input.events.includes('onErrorOccurred')) updateTransport(event, 'failed');
      if (input.events.includes('cancel_before_send')) event.transport = 'blocked_pre_send';
      return { transport: event.transport, httpStatus: event.status, recipientStored: 'unknown',
        attemptedReuse: input.match === 'exact', confirmedDisclosure: false };
    },
    classification(input) {
      return input.format === 'rta' ? publicIdMatch(input.decoded, input.publicObjectId, input.sensitiveOriginMatch)
        : requestClassification(input);
    },
    coverage(input) {
      return input.networkTrace === null ? { networkCalls: null, blockedCount: null, siteSafety: 'unknown' }
        : coverageAtLimit(input.recorded, input.displayLimit, input.dropped);
    },
    async navigation(input) {
      const { session, report } = journal('https://' + input.committedTopHost);
      session.commit('https://' + input.committedTopHost);
      const target = { id: 2, method: 'GET', resourceType: 'mainFrame', url: 'https://' + input.targetHost };
      await session.allow(target);
      session.decision(target, input.decision === 'block', 'policy');
      return { lastCommittedHost: report.finalHost, attemptedHost: report.redirects[0].host, reachedTarget: report.redirects[0].committed };
    },
    dom(input) {
      if (!input.snapshots) return formRecipients(input.document, input.formAction, [input.buttonFormAction], input.password);
      const report = localReport('https://a.example/');
      for (const sample of input.snapshots) mergePage(report, { forms: 0, codes: sample.otp, links: [], actionHosts: [] }, sample.ms);
      const first = report.page.snapshots.find(item => item.codes);
      return { otpSeen: !!first, firstObservedMs: first?.ms, submissionObserved: false };
    },
    content: classifyCommand,
    repository(input) {
      return { declaredHookA: inspectManifest(input.manifestA).declared, declaredHookB: inspectManifest(input.manifestB).declared,
        executed: false, coverage: input.treeTruncated ? 'partial' : 'complete' };
    },
    links(input) {
      const result = linkAction(input.href, input.configuredWrapperHost);
      return { ...result, fileCandidate: !!result.fileType, downloadObserved: false, networkCalls: 0,
        httpQueryHasUtm: result.queryKeys.some(key => key.startsWith('utm_')), navigationConfirmed: false,
        recognizedWrapper: !!result.candidate, autoAllow: false };
    },
    qr: input => ({ ...compareQr(input.page, input.qr), networkCalls: 0 }),
    package: input => input.permissions ? permissions(input) : comparePackage({ fileId: input.pageFileId }, { fileId: input.catalogFileId }),
  };
  for (const scenario of cases.synthetic) {
    test(scenario.id + ' · ' + scenario.stage, { skip: scenario.stage === 'provider' ? 'Reputation excluded' : false }, async () => {
      check(await stages[scenario.stage](scenario.input), scenario.expect);
    });
  }
}
