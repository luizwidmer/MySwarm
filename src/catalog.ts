import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { environment } from './cli.js';
import { catalogFrom, type Model } from './manager.js';

// Metadata only. Never create a thread or start a model turn during discovery.
export function discover(binary: string): Promise<Model[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary,
      ['app-server', '--stdio', '--disable', 'plugins', '--disable', 'apps', '-c', 'model_provider="openai"'],
      { env: environment(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const timer = setTimeout(() => fail('Codex model discovery timed out.'), 12000);
    const send = (x: unknown) => child.stdin.write(JSON.stringify(x) + '\n');
    let closed = false;
    function close() {
      closed = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
    }
    function fail(msg: string) {
      if (!closed) {
        close();
        reject(Error(msg));
      }
    }
    child.on('error', (err) => fail(err.message));
    child.stdin.on('error', () => fail('Codex closed the catalog connection.'));
    child.on('close', () => fail('Codex closed before returning models.'));
    let request = 2;
    const rows: unknown[] = [];
    const page = (cursor?: string) =>
      send({ id: request, method: 'model/list', params: { limit: 200, includeHidden: false, cursor } });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (closed) return;
      try {
        const msg = JSON.parse(line);
        if (msg.error) return fail(String(msg.error.message).slice(0, 300));
        if (msg.id === 1) {
          send({ method: 'initialized' });
          page();
        } else if (msg.id === request) {
          rows.push(...msg.result.data);
          if (msg.result.nextCursor && request < 10) {
            request++;
            page(msg.result.nextCursor);
            return;
          }
          const models = catalogFrom(rows);
          close();
          resolve(models);
        }
      } catch (e) {
        fail('Cannot load Codex model catalog. ' + String(e).slice(0, 260));
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'myswarm', version: '0.1.10' }, capabilities: { experimentalApi: true } },
    });
  });
}
