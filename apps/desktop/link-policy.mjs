import { linkAction, objectFor } from './link-evidence.mjs';

const shorteners = new Set(['bit.ly', 't.co', 'tinyurl.com', 'is.gd', 'cutt.ly', 'shorturl.at', 'rebrand.ly', 'ow.ly']);
const privateKey = /(?:token|pass|session|auth|secret|signature|^sig$|^code$|key|email|ticket|^sid$|^state$|^nonce$)/i;
const redirectKey = /^(?:redirect(?:_uri)?|return(?:_to|url)?|next|target|url|dest(?:ination)?|continue)$/i;
const sensitivePath = /(?:reset|invite|magic[-_]?link|verify|[a-z0-9_-]{28,})/i;
const control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/u;

export function restrictedHost(host) {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (name.startsWith('[')) {
    // Only global unicast IPv6, excluding documentation and transition ranges.
    return !/^\[[23]/.test(name) || /^\[2001:(?:db8|0|[0-9a-f]{1,2}):|^\[2002:|^\[3fff:/.test(name);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) {
    const [a, b, c] = name.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && c <= 2))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113);
  }
  return !name.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home|onion)$/.test(name);
}

export const profileBlockedHosts = new Set();

export function parseBlockedHosts(text) {
  if (typeof text !== 'string' || text.length > 32768) throw new Error('The host list is too long.');
  const list = new Set();
  for (const line of text.split(/\r?\n/)) {
    const name = line.trim();
    if (!name) continue;
    if (/[\s/@?#:%\\]/.test(name)) throw new Error('Enter one domain name per line.');
    const host = new URL('https://' + name).hostname.replace(/\.$/, '');
    if (!host || host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new Error('Enter one domain name per line.');
    }
    list.add(host);
  }
  return list;
}

export function inspectLink(raw, { expected, fixture = false, unicode = value => value, blockedHosts = profileBlockedHosts } = {}) {
  const result = { level: 'green', host: '', unicode: '', address: '', scheme: '', port: '',
    targets: [], findings: [], sensitive: false };
  const flag = (level, category, message, confidence = 'high', code = category.toLowerCase()) => {
    result.findings.push({ level, category, message, confidence, code });
    if (level === 'red' || result.level === 'green') result.level = level;
  };
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || control.test(raw) || raw.trim() !== raw ||
      /%(?![a-f0-9]{2})/i.test(raw)) {
    flag('red', 'Address', 'Invalid or ambiguous address. Check spaces, escapes and invisible characters.', 'high', 'invalid');
    return result;
  }
  let url;
  try { url = new URL(raw); } catch {
    flag('red', 'Address', 'Enter a complete HTTPS address.', 'high', 'invalid');
    return result;
  }
  result.host = url.hostname;
  result.unicode = unicode(url.hostname);
  result.scheme = url.protocol;
  result.port = url.port || (url.protocol === 'https:' ? '443' : '');
  const authority = raw.split('://')[1]?.split(/[/?#]/)[0];
  if (!/^https:\/\/[^/\s]/i.test(raw) || url.protocol !== 'https:' || url.href.length > 4096) {
    flag('red', 'Address', 'Only absolute HTTPS addresses are allowed.', 'high', 'scheme');
  }
  if (url.username || url.password || authority?.includes('@')) {
    flag('red', 'Impersonation', 'Credentials or an @ sign before the host can hide the destination.', 'high', 'credentials');
  }
  const host = url.hostname.replace(/\.$/, '');
  const localFixture = fixture && host === '127.0.0.1';
  if (restrictedHost(host) && !localFixture) flag('red', 'Network', 'Local, private or reserved destination.', 'high', 'private_host');
  if (blockedHosts.has(host)) flag('red', 'Reputation', 'This host is on the local blocklist.', 'high', 'blocklist');
  result.object = objectFor(raw);
  result.action = linkAction(raw);
  result.fragment = !!url.hash;
  result.queryCount = 0;
  result.matches = [];
  if (expected) {
    let comparison;
    try { comparison = parseBlockedHosts(expected); } catch { comparison = undefined; }
    result.expected = comparison?.size === 1 ? [...comparison][0] : '';
    if (!result.expected || !comparison.has(host)) {
      result.matches.push('input');
      flag('yellow', 'Impersonation', 'The host differs from the expected domain.', 'high', 'expected_host');
    }
  }
  if (!localFixture && (url.port || /^\d+\.\d+\.\d+\.\d+$|^\[/.test(host))) {
    flag('yellow', 'Address', 'IP address or non-standard port. Check the destination.', 'high', 'port');
  }
  if (shorteners.has(host)) flag('yellow', 'Redirect', 'Short link. The final destination is unknown.', 'high', 'shortener');
  if (/(^|\.)xn--/.test(host)) {
    const mixed = result.unicode.split('.').some(label => /[a-z]/i.test(label) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(label));
    if (mixed || result.unicode === host) flag('yellow', 'Impersonation', 'Check the international domain for similar-looking characters.', 'medium', 'idn');
  }
  if (/%25[0-9a-f]{2}/i.test(raw)) flag('yellow', 'Address', 'The URL may contain nested encoding.', 'medium', 'nested_encoding');
  let decodedPath = url.pathname;
  try { decodedPath = decodeURIComponent(url.pathname); } catch {
    flag('red', 'Address', 'Invalid encoding in the path.', 'high', 'path_encoding');
  }
  if (control.test(decodedPath)) flag('red', 'Address', 'The path contains encoded control characters.', 'high', 'control');
  result.privatePath = sensitivePath.test(decodedPath);
  if (result.privatePath || /(?:token|access|session|key|secret|code|auth)=/i.test(url.hash)) result.sensitive = true;
  let count = 0;
  for (const [key, value] of url.searchParams) {
    if (++count > 100) {
      flag('red', 'Address', 'Too many parameters to inspect.', 'high', 'parameters');
      break;
    }
    if (privateKey.test(key) || sensitivePath.test(value) && !/^(?:utm_|gclid|fbclid)/i.test(key)) result.sensitive = true;
    result.queryCount = count;
    const nested = /^(?:https?:)?(?:%2f|\/){2}/i.test(value);
    if (redirectKey.test(key) || nested) {
      if (result.targets.length >= 16) {
        result.targetLimit = true;
        continue;
      }
      try {
        const destination = new URL(nested && !value.includes('//') ? decodeURIComponent(value) : value, url);
        if (destination.hostname && destination.hostname !== url.hostname && !result.targets.includes(destination.hostname)) {
          result.targets.push(destination.hostname);
          flag('yellow', 'Redirect', 'A parameter points to another host. The redirect is unconfirmed.', 'medium');
        }
      } catch {
        flag('yellow', 'Redirect', 'A possible destination parameter could not be parsed.', 'low');
      }
    }
  }
  if (result.action.candidate) {
    const candidateHost = new URL(result.action.candidate).hostname;
    if (result.targets.length < 16 && !result.targets.includes(candidateHost)) result.targets.push(candidateHost);
    flag('yellow', 'Redirect', 'A wrapper contains a possible destination. No navigation was confirmed.', 'medium', 'wrapped_target');
  }
  if (result.action.fileType) flag('yellow', 'Downloads', 'The address path suggests a file. Its content has not been verified.', 'low', 'file_candidate');
  if (result.sensitive) flag('yellow', 'Disclosure', 'Possible private link or access token. Opening it may disclose or activate it.', 'medium');
  if (result.level !== 'red') result.address = url.href;
  if (result.level === 'red') result.object = undefined;
  return result;
}

export const linkStatus = { green: 'No local warnings', yellow: 'Confirmation required', red: 'Blocked' };
