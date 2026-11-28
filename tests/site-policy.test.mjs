import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedSiteUrl, denySitePermissions, guardSiteNetwork, publicSiteUrl, siteReference, siteViewOptions } from '../apps/desktop/site-policy.mjs';

test('Site navigation requires HTTPS and excludes embedded credentials', () => {
  const fixture = 'http://127.0.0.1:8123';
  assert.equal(allowedSiteUrl('https://example.test/'), 'https://example.test/');
  for (const url of [fixture, 'file:///C:/Windows/', 'data:text/html,content', 'https://user:pass@example.test/', 'broken']) {
    assert.equal(allowedSiteUrl(url), null);
  }
});

test('a Site view uses the supplied isolated session with no Node integration or bridge preload', () => {
  const profile = {};
  const { webPreferences: preferences } = siteViewOptions(profile);
  assert.equal(preferences.session, profile);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.webSecurity, true);
  assert.equal(preferences.preload, undefined);
  assert.equal(preferences.disableDialogs, true);
  assert.equal(preferences.disableHtmlFullscreenWindowResize, true);
});

test('a saved Site reference strips query and fragment and bounds plain title', () => {
  assert.deepEqual(siteReference('https://example.test/reference?token=example#private', 'Lighting\u0000plan'), {
    url: 'https://example.test/reference', title: 'Lighting plan',
  });
});

test('the Site URL port keeps page query parameters and removes session parameters', () => {
  assert.equal(publicSiteUrl('https://example.test/watch?v=abc&token=key&oauth_state=private#fragment'),
    'https://example.test/watch?v=abc');
  assert.equal(publicSiteUrl('https://user:pass@example.test/'), null);
});

test('a Site session denies permission, device and screen-capture requests', () => {
  const handlers = {};
  denySitePermissions({
    setPermissionCheckHandler(handler) { handlers.check = handler; },
    setPermissionRequestHandler(handler) { handlers.request = handler; },
    setDevicePermissionHandler(handler) { handlers.device = handler; },
    setDisplayMediaRequestHandler(handler) { handlers.display = handler; },
  });
  assert.equal(handlers.check(), false);
  assert.equal(handlers.device(), false);
  handlers.request({}, 'media', granted => assert.equal(granted, false));
  handlers.display({}, streams => assert.equal(streams, null));
});

test('a proxied Site accepts only its own SOCKS route and blocks while the route changes', async () => {
  const handlers = {};
  let expected;
  let resolved = 'DIRECT';
  guardSiteNetwork({
    webRequest: {
      onBeforeRequest(handler) { handlers.request = handler; },
      onHeadersReceived(handler) { handlers.response = handler; },
    },
    async resolveProxy() { return resolved; },
  }, () => expected);
  const url = 'https://example.test/';
  const request = () => new Promise(resolve => handlers.request({ url }, resolve));
  assert.deepEqual(await request(), { cancel: false });
  expected = null;
  assert.deepEqual(await request(), { cancel: true });
  expected = 'SOCKS5 127.0.0.1:8000';
  assert.deepEqual(await request(), { cancel: true });
  resolved = expected + '; DIRECT';
  assert.deepEqual(await request(), { cancel: true });
  resolved = expected;
  assert.deepEqual(await request(), { cancel: false });
  let answer;
  handlers.response({ responseHeaders: { 'x-dns-prefetch-control': ['on'], 'Content-Type': ['text/html'] } }, value => { answer = value; });
  assert.deepEqual(answer.responseHeaders, { 'Content-Type': ['text/html'], 'X-DNS-Prefetch-Control': ['off'] });
  const pending = request();
  expected = null;
  assert.deepEqual(await pending, { cancel: true });
});
