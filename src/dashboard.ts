// Local browser host. Shares the database and controller with the MCP transport.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { randomBytes, createHmac } from 'node:crypto';
import { dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { Store, dbPath } from './store.js';
import { brief, conditional, dashboard, handoff, issue } from './controller.js';
import { create, createInput, command, id } from './domain.js';
import { discover } from './catalog.js';
import { codexBinary } from './cli.js';
import { profiles } from './manager.js';
import { z } from 'zod';

const db = dbPath();
mkdirSync(dirname(db), { recursive: true, mode: 0o700 });
const key = db + '.dashboard-key';
const newKey = () => randomBytes(32).toString('hex');
try {
  writeFileSync(key, newKey(), { mode: 0o600, flag: 'wx' });
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
}
const secret = readFileSync(key, 'utf8');
if (!/^[a-f0-9]{64}$/.test(secret)) throw Error('Invalid dashboard key.');
const proof = (message: string) => createHmac('sha256', secret).update(message).digest('hex');
const session = proof('browser');
const grant = db + '.dashboard-launch';
function redeem(ticket: unknown) {
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) return false;
  try {
    if (Date.now() - statSync(grant).mtimeMs > 60000 || readFileSync(grant, 'utf8') !== ticket) return false;
    unlinkSync(grant);
    return true;
  } catch {
    return false;
  }
}
const address = '127.0.0.1';
const port = Number(process.env.MYSWARM_PORT || 47831);
const origin = 'http://' + address + ':' + port;
const html = readFileSync(new URL('./dashboard.html', import.meta.url));
const icon = readFileSync(new URL('../assets/bee.svg', import.meta.url));
const store = new Store(db);
const select = z.object({ id: id.optional() }).strict();
const update = command.extend({ mergeRouting: z.boolean().optional() });
async function dispatch(path: string, input: unknown) {
  switch (path) {
    case '/api/status': {
      const { id, compact, ifCurrent } = select.extend({ compact: z.boolean().optional(), ifCurrent: z.string().length(64).optional() }).parse(input);
      const data = dashboard(store, id, compact);
      return compact && data.current ? { ...data, current: brief(data.current, true) } : conditional(data, ifCurrent);
    }
    case '/api/report': {
      const request = z.object({ id, run: z.string().optional() }).strict().parse(input);
      return handoff(store, request.id, request.run);
    }
    case '/api/manager': {
      const { id } = select.parse(input);
      const models = await discover(codexBinary());
      return {
        models,
        defaults: profiles(models),
        routing: id ? store.state(id).settings.routing || {} : {},
      };
    }
    case '/api/create': {
      const s = create(createInput.parse(input));
      store.save(s);
      return store.project(s);
    }
    case '/api/command':
      return issue(store, update.parse(input));
    case '/api/stop_all':
      z.object({}).strict().parse(input);
      store.stopAll();
      return dashboard(store);
    default:
      throw Error('Unknown dashboard command.');
  }
}
const server = createServer(async (req, res) => {
  const send = (code: number, body: string | Buffer, mime = 'text/plain; charset=utf-8') => {
    res.writeHead(code, {
      'Content-Type': mime,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(body);
  };
  try {
    if (req.headers.host !== address + ':' + port) return send(403, 'Local connections only.');
    const url = req.url || '';
    if (req.method === 'GET') {
      if (url === '/') return send(200, html, 'text/html; charset=utf-8');
      if (url === '/favicon.ico') return send(200, icon, 'image/svg+xml');
      if (url === '/health') return send(200, 'MySwarm');
      if (/^\/health\/[a-f0-9]{64}$/.test(url)) return send(200, proof(url));
      return send(404, 'Missing page');
    }
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json'
    )
      return send(403, 'Local requests only.');
    const reconnect = 'Open MySwarm from your Desktop or Start menu to reconnect.';
    if (url !== '/session' && req.headers.authorization !== 'Bearer ' + session) return send(401, reconnect);
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 128 * 1024) return send(413, 'Request too large.');
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (url === '/session') return redeem(input?.ticket) ? send(200, session) : send(401, reconnect);
    send(200, JSON.stringify(await dispatch(url, input)), 'application/json');
  } catch (e) {
    send(400, e instanceof Error ? e.message : 'Command failed.');
  }
});
async function launch() {
  const ticket = newKey();
  writeFileSync(grant, ticket, { mode: 0o600 });
  const link = origin + '/#' + ticket;
  if (process.argv.includes('--open') && process.platform === 'win32') {
    spawn('explorer.exe', [link], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  } else console.log(link);
}
server.once('error', async (e: NodeJS.ErrnoException) => {
  store.close();
  if (e.code !== 'EADDRINUSE') throw e;
  const check = '/health/' + newKey();
  const res = await fetch(origin + check, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!res.ok || (await res.text()) !== proof(check))
    throw Error('MySwarm dashboard port is occupied by another service or profile.');
  await launch();
});
server.listen(port, address, launch);
