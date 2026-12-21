import { spawn } from 'node:child_process';
import { createConnection, createServer, isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { verifyXrayFile, xrayRelease } from './xray-release.mjs';

const loopback = '127.0.0.1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const networks = new Set(['tcp', 'raw', 'ws', 'grpc', 'httpupgrade', 'xhttp']);
const securityModes = new Set(['none', 'tls', 'reality']);

export function vlessOutbound(link) {
  if (typeof link !== 'string' || link.length > 8192 || !/^vless:\/\//i.test(link.trim()) || /[\u0000-\u001f]/.test(link.trim())) {
    throw new Error('Enter a vless:// link.');
  }
  let url;
  try { url = new URL(link.trim()); } catch { throw new Error('Enter a valid vless:// link.'); }
  const id = url.username;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port);
  if (!uuid.test(id) || url.password || !host || (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || (url.pathname && url.pathname !== '/')) {
    throw new Error('This VLESS link needs a UUID, server and port.');
  }
  const get = key => url.searchParams.get(key) ?? '';
  const network = get('type') || 'tcp';
  const security = get('security') || 'none';
  const flow = get('flow');
  const encryption = get('encryption') || 'none';
  if (!networks.has(network) || !securityModes.has(security) ||
      (flow && !['xtls-rprx-vision', 'xtls-rprx-vision-udp443'].includes(flow)) ||
      (encryption !== 'none' && !/^mlkem768x25519plus\.[a-zA-Z0-9_.-]+$/.test(encryption)) ||
      ((network === 'tcp' || network === 'raw') && get('headerType') && get('headerType') !== 'none')) {
    throw new Error('This VLESS transport, encryption or flow is unsupported.');
  }

  const streamSettings = { network, security };
  const serverName = get('sni');
  const fingerprint = get('fp');
  if (security === 'tls') {
    streamSettings.tlsSettings = { serverName, fingerprint, alpn: get('alpn').split(',').filter(Boolean) };
  }
  if (security === 'reality') {
    const publicKey = get('pbk');
    const shortId = get('sid');
    if (!/^[a-zA-Z0-9_-]{43}$/.test(publicKey) || !/^(?:[a-f0-9]{2}){0,8}$/i.test(shortId)) {
      throw new Error('This REALITY link needs a valid public key and short ID.');
    }
    streamSettings.realitySettings = { serverName, fingerprint: fingerprint || 'chrome',
      publicKey, shortId, spiderX: get('spx') };
    if (get('pqv')) streamSettings.realitySettings.mldsa65Verify = get('pqv');
  }
  if (network === 'ws') streamSettings.wsSettings = { path: get('path') || '/', host: get('host') };
  if (network === 'grpc') streamSettings.grpcSettings = { serviceName: get('serviceName'),
    authority: get('authority'), multiMode: get('mode') === 'multi' };
  if (network === 'httpupgrade') streamSettings.httpupgradeSettings = { path: get('path') || '/', host: get('host') };
  if (network === 'xhttp') streamSettings.xhttpSettings = { path: get('path') || '/', host: get('host'), mode: get('mode') || 'auto' };
  return { protocol: 'vless', settings: { vnext: [{ address: host, port, users: [{ id, flow, encryption }] }] }, streamSettings };
}

async function choosePort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

function available(host, port, timeout, signal) {
  signal.throwIfAborted();
  return new Promise(resolve => {
    const socket = createConnection({ host, port });
    const abort = () => finish(false);
    const finish = result => {
      signal.removeEventListener('abort', abort);
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    signal.addEventListener('abort', abort, { once: true });
    socket.setTimeout(timeout, () => finish(false));
  });
}

export function vlessChain(links) {
  return links.map((link, index) => {
    const outbound = { ...vlessOutbound(link), tag: 'hop-' + index };
    if (index) outbound.streamSettings.sockopt = { dialerProxy: 'hop-' + (index - 1) };
    return outbound;
  }).reverse();
}

export async function startVless(executable, link, signal, onExit, upstream = []) {
  const outbounds = vlessChain(link ? [...upstream, link] : upstream);
  if (!await verifyXrayFile(executable, xrayRelease.executableSha256).catch(() => false)) {
    throw new Error('The built-in Xray executable is missing or failed verification.');
  }
  const { address, port: serverPort } = outbounds.at(-1).settings.vnext[0];
  if (!await available(address, serverPort, 3000, signal)) {
    throw new Error('The VLESS server is unreachable.');
  }
  const port = await choosePort();
  signal.throwIfAborted();
  const config = {
    log: { access: 'none', error: 'none', loglevel: 'none' },
    inbounds: [{ listen: loopback, port, protocol: 'socks', settings: { auth: 'noauth', udp: false } }],
    outbounds,
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^xray_/i.test(key)));
  const child = spawn(executable, ['run', '-config=stdin:', '-format=json'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env,
  });
  let exited = false;
  let ready = false;
  function ended() {
    if (exited) return;
    exited = true;
    if (ready && !signal.aborted) onExit();
  }
  child.once('error', ended);
  child.once('exit', ended);
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(config));
  const close = () => { if (!exited) child.kill(); };
  signal.addEventListener('abort', close, { once: true });
  child.once('close', () => signal.removeEventListener('abort', close));
  try {
    for (let attempt = 0; attempt < 50 && !exited; attempt++) {
      signal.throwIfAborted();
      if (await available(loopback, port, 200, signal) && !exited) {
        ready = true;
        return { proxyRules: 'socks5://' + loopback + ':' + port, resolved: 'SOCKS5 ' + loopback + ':' + port, pid: child.pid, close };
      }
      await delay(100, undefined, { signal });
    }
    throw new Error('Xray could not start with this VLESS link. Check the link and Xray version.');
  } catch (error) {
    close();
    throw error;
  }
}
