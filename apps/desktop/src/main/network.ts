/**
 * Network watch: whether this machine can reach the model providers now.
 *
 * Every 20 s (every 5 s while offline) it opens a TCP connection to the providers' API hosts on port 443. Two misses in
 * a row mark the machine offline; one success marks it online again. While offline, a session that fails waits for the
 * network instead of spending its retries and handoffs (SessionManager `online`), and the pipeline starts no new agent
 * steps. When the network comes back, every waiting session resumes and the pipelines advance.
 */
import { Socket } from 'node:net';

const HOSTS = ['api.anthropic.com', 'chatgpt.com', 'api.openai.com'];

/** Resolves true when one host accepts a TCP connection on 443 within the timeout. */
export function reachable(hosts = HOSTS, timeoutMs = 4000): Promise<boolean> {
  return new Promise((done) => {
    let left = hosts.length;
    let settled = false;
    const sockets: Socket[] = [];
    const finish = (ok: boolean) => {
      if (settled) return;
      if (ok || --left <= 0) {
        settled = true;
        for (const s of sockets) s.destroy();
        done(ok);
      }
    };
    for (const host of hosts) {
      const s = new Socket();
      sockets.push(s);
      s.setTimeout(timeoutMs);
      s.once('connect', () => finish(true));
      s.once('timeout', () => finish(false));
      s.once('error', () => finish(false));
      s.connect(443, host);
    }
  });
}

export interface NetworkWatch {
  online: () => boolean;
  /** When the last change happened (ISO), and since when the machine has been offline (null when online). */
  state: () => { online: boolean; since: string; offlineSince: string | null };
  stop: () => void;
}

export function watchNetwork(opts: {
  onChange: (online: boolean) => void;
  probe?: () => Promise<boolean>;
  everyMs?: number;
  offlineEveryMs?: number;
}): NetworkWatch {
  const probe = opts.probe ?? (() => reachable());
  let online = true;
  let misses = 0;
  let since = new Date().toISOString();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const tick = async () => {
    let ok = true;
    try {
      ok = await probe();
    } catch {
      ok = false;
    }
    if (stopped) return;
    if (ok) {
      misses = 0;
      if (!online) {
        online = true;
        since = new Date().toISOString();
        opts.onChange(true);
      }
    } else if (++misses >= 2 && online) {
      online = false;
      since = new Date().toISOString();
      opts.onChange(false);
    }
    timer = setTimeout(tick, online ? (opts.everyMs ?? 20_000) : (opts.offlineEveryMs ?? 5_000));
    (timer as { unref?: () => void }).unref?.();
  };
  timer = setTimeout(tick, 1_000);
  (timer as { unref?: () => void }).unref?.();
  return {
    online: () => online,
    state: () => ({ online, since, offlineSince: online ? null : since }),
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
