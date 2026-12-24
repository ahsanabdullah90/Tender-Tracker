/**
 * Loaded into the built server before the app (`node --import`) by the journey test (UP-7).
 *
 * Every request the app makes to the internet (portal pages, documents, AI calls) goes to the test's own fake
 * server instead, as `http://127.0.0.1:<port>/<original host>/<path>`. Any other connection that is not to this
 * PC is refused, and so is starting any other program (a browser would bypass all of the above). So the test can
 * never reach a real portal, spend on a real AI, or change the PC.
 */
import childProcess from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const upstream = new URL(process.env.TT_E2E_UPSTREAM);
const isLocal = host => !host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
const rewritten = url => `${upstream.origin}/${url.hostname}${url.pathname}${url.search}`;

const realFetch = globalThis.fetch;
const offlineFetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (isLocal(url.hostname)) return realFetch(input, init);
  // The app's undici dispatcher (TLS settings for real portals) must not be applied to the fake server.
  const { dispatcher: _dispatcher, ...rest } = init;
  return realFetch(rewritten(url), rest);
};
// `fetchWithDispatcher` only goes through `globalThis.fetch` when it looks replaced; this marks it as such.
offlineFetch.mock = true;
globalThis.fetch = offlineFetch;

const realHttpRequest = http.request;
function redirected(realRequest) {
  return function request(first, second, third) {
    const callback = [second, third].find(arg => typeof arg === 'function');
    const extra = second && typeof second === 'object' ? second : {};
    let url;
    let options;
    if (typeof first === 'string' || first instanceof URL) {
      url = new URL(first);
      options = extra;
    } else {
      options = { ...first, ...extra };
      const host = options.hostname || options.host || 'localhost';
      url = new URL(`${options.protocol || 'http:'}//${host}${options.path || '/'}`);
    }
    if (isLocal(url.hostname)) return realRequest.call(this, first, second, third);
    return realHttpRequest.call(
      http,
      rewritten(url),
      { method: options.method || 'GET', headers: options.headers, timeout: options.timeout },
      callback
    );
  };
}
for (const mod of [http, https]) {
  mod.request = redirected(mod.request);
  mod.get = function get(...args) {
    const req = mod.request(...args);
    req.end();
    return req;
  };
}

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = first && typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : '';
  if (!isLocal(host)) throw new Error(`[e2e] blocked a real network connection to ${host}`);
  return realConnect.apply(this, args);
};

// No other program may be started: a hidden browser would reach real portals, and task or script commands would
// change the PC. `attrib` (marks bid folder files) is the one the journey needs.
const allowed = /(^|[\\/])attrib(\.exe)?$/i;
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const real = childProcess[name];
  childProcess[name] = function guarded(command, ...rest) {
    if (!allowed.test(String(command))) throw new Error(`[e2e] blocked the command ${command}`);
    return real.call(this, command, ...rest);
  };
}
syncBuiltinESMExports();
