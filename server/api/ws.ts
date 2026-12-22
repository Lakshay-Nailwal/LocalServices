import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Orchestrator } from '../core/orchestrator.ts';
import type { ClientMessage, DashboardState, ServerMessage } from '../types.ts';
import { isTrusted } from './security.ts';

const MAX_WAITING = 8 * 1024 * 1024;
const LOG_BATCH_MS = 50;
const STATE_BATCH_MS = 100;

/** Pushes state and logs to every open page. */
export function attachSocket(server: Server, deps: { orchestrator: Orchestrator; trustedPorts: number[]; state(): Promise<DashboardState> }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const { orchestrator } = deps;

  const send = (ws: WebSocket, message: ServerMessage) => {
    if (ws.readyState !== ws.OPEN) return;
    // A page that stopped reading would otherwise pile up logs in memory. It reconnects by itself.
    if (ws.bufferedAmount > MAX_WAITING) ws.terminate();
    else ws.send(JSON.stringify(message));
  };

  let stateTimer: NodeJS.Timeout | undefined;
  const broadcast = () => {
    if (!wss.clients.size) return;
    stateTimer ??= setTimeout(async () => {
      stateTimer = undefined;
      const state = await deps.state();
      for (const ws of wss.clients) send(ws, { type: 'state', state });
    }, STATE_BATCH_MS);
  };

  server.on('upgrade', (request, socket, head) => {
    if (new URL(request.url ?? '/', 'http://localhost').pathname !== '/ws' || !isTrusted(request, deps.trustedPorts)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const subscriptions = new Map<string, () => void>();
      ws.on('error', () => {});
      ws.on('close', () => { for (const end of subscriptions.values()) end(); });
      ws.on('message', (data) => {
        let message: ClientMessage;
        try { message = JSON.parse(String(data)); } catch { return; }
        const id = message?.serviceId;
        if (typeof id !== 'string') return;
        subscriptions.get(id)?.();
        subscriptions.delete(id);
        if (message.type === 'subscribe') {
          const end = follow(ws, id, Number(message.afterSeq) || 0);
          if (end) subscriptions.set(id, end);
        }
      });
      void deps.state().then((state) => send(ws, { type: 'state', state }));
    });
  });

  function follow(ws: WebSocket, serviceId: string, afterSeq: number): (() => void) | null {
    let log;
    try { log = orchestrator.logs(serviceId); } catch { return null; }
    let sent = afterSeq;
    let timer: NodeJS.Timeout | undefined;
    const flush = () => {
      timer = undefined;
      const entries = log.since(sent);
      if (!entries.length) return;
      sent = entries.at(-1)!.seq;
      send(ws, { type: 'logs', serviceId, entries });
    };
    const onEntry = () => { timer ??= setTimeout(flush, LOG_BATCH_MS); };
    const onClear = () => send(ws, { type: 'cleared', serviceId });
    log.on('entry', onEntry).on('clear', onClear);
    flush();
    return () => { clearTimeout(timer); log.off('entry', onEntry).off('clear', onClear); };
  }

  orchestrator.on('change', broadcast);
  // Branches and free memory change without telling us.
  const poll = setInterval(() => { if (wss.clients.size) void orchestrator.refresh(); }, 10_000);

  return {
    broadcast,
    clients: () => wss.clients.size,
    close() {
      clearInterval(poll);
      clearTimeout(stateTimer);
      orchestrator.off('change', broadcast);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
