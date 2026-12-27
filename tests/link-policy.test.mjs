import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainToUnicode } from 'node:url';
import { inspectLink, parseBlockedHosts } from '../apps/desktop/link-policy.mjs';
import { guardSiteNetwork } from '../apps/desktop/site-policy.mjs';

test('the local check reports the parsed host and does not confuse a parameter with a redirect', () => {
  const report = inspectLink('https://пример.рф/?next=https%3A%2F%2Fother.example%2F&token=secret', { unicode: domainToUnicode });
  assert.equal(report.host, 'xn--e1afmkfd.xn--p1ai');
  assert.equal(report.unicode, 'пример.рф');
  assert.deepEqual(report.targets, ['other.example']);
  assert.equal(report.level, 'yellow');
  assert.equal(report.sensitive, true);
  assert.doesNotMatch(JSON.stringify(report.findings), /secret/);
  assert.equal(inspectLink('https://example.org/').level, 'green');
  assert.equal(inspectLink('https://example.org/', { expected: 'other.example' }).level, 'yellow');
  assert.equal(inspectLink('https://example.org/', { blockedHosts: new Set(['example.org']) }).level, 'red');
});

test('the local blocklist accepts exact names and normalizes international domains', () => {
  const blockedHosts = parseBlockedHosts('Example.org\nпример.рф\n');
  assert.equal(inspectLink('https://example.org/', { blockedHosts }).level, 'red');
  assert.equal(inspectLink('https://пример.рф/', { blockedHosts }).level, 'red');
  assert.equal(inspectLink('https://sub.example.org/', { blockedHosts }).level, 'green');
  assert.throws(() => parseBlockedHosts('https://example.org/path'));
});

test('ambiguous syntax, credentials, non-HTTPS and hidden private hosts are blocked', () => {
  for (const address of ['https://a.example@b.example/', 'http://example.org', 'https://localhost/',
    'https://127.1/', 'https://0x7f000001/', 'https://[::ffff:127.0.0.1]', 'https://[fe80::1]',
    'https://10.0.0.1/', 'https://169.254.169.254/', 'https://example.org/%0a', 'https://example.org/%zz',
    'https://example.org/\\x', 'https://example.org/\u202e', 'https://example.org/\n']) {
    assert.equal(inspectLink(address).level, 'red', address);
  }
});

test('one request guard blocks a warning before proxy resolution and fails closed if the route changes', async () => {
  let handler, route = 'SOCKS5 127.0.0.1:9000', resolutions = 0;
  const profile = {
    webRequest: { onBeforeRequest(fn) { handler = fn; }, onHeadersReceived() {} },
    resolveProxy: async () => { resolutions++; return route; },
  };
  const request = url => new Promise(resolve => handler({ url }, resolve));
  guardSiteNetwork(profile, () => route, true, details => inspectLink(details.url).level === 'green');
  assert.deepEqual(await request('https://example.org/?token=secret'), { cancel: true });
  assert.equal(resolutions, 0);
  const pending = request('https://example.org/');
  route = null;
  assert.deepEqual(await pending, { cancel: true });
  assert.deepEqual(await request('https://example.org/'), { cancel: true });
});
