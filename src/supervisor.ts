import { setTimeout as delay } from 'node:timers/promises';
import { Store } from './store.js';
import { Engine } from './engine.js';
import { launcher } from './cli.js';
import { event, active } from './domain.js';

const [id, token] = process.argv.slice(2);
if (!id || !token || !process.env.MYSWARM_CODEX) throw Error('Missing supervisor parameters.');
const store = new Store();
const engine = new Engine(store, id, token, launcher(process.env.MYSWARM_CODEX));
try {
  // Release dead leases even when every dashboard is closed and another
  // swarm is waiting for the shared ceiling.
  for (;;) {
    store.recover();
    if (!engine.tick()) break;
    await delay(300);
  }
} catch (e) {
  for (const handle of engine.live.values()) handle.stop();
  store.tx(() => {
    const s = store.get(id);
    if (s.owner !== token) return;
    for (const r of active(s)) {
      r.cancel = 'Supervisor failure';
      r.status = 'stopping';
    }
    if (s.status === 'running') s.status = 'attention';
    s.wake = false;
    s.supervisorWarning = 'Supervisor failure. ' + String(e).slice(0, 300);
    event(s, 'Control', s.supervisorWarning);
    s.beat = 0;
    store.save(s);
  });
  store.recover();
} finally {
  store.close();
}
