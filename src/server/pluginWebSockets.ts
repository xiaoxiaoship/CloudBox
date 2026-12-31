import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { CoreServices } from '../core/container.ts';
import type { PluginWebSocketMeta, PluginWebSocketTransport } from '../core/services/pluginService.ts';

const PLUGIN_WS_PREFIX = '/api/plugins/';
const PLUGIN_NAME = /^[a-z][a-z0-9-]{1,63}$/;

interface Attachment {
  close(): void;
}

function rejectUpgrade(socket: Duplex, status: number, code: string, message: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ code, message });
  const reason = status === 401 ? 'Unauthorized'
    : status === 403 ? 'Forbidden'
      : status === 404 ? 'Not Found'
        : status === 429 ? 'Too Many Requests'
          : status === 503 ? 'Service Unavailable'
            : status === 504 ? 'Gateway Timeout'
              : 'Bad Request';
  try {
    socket.write(
      `HTTP/1.1 ${status} ${reason}\r\n`
      + 'Content-Type: application/json; charset=utf-8\r\n'
      + `Content-Length: ${Buffer.byteLength(body)}\r\n`
      + 'Connection: close\r\n'
      + 'Cache-Control: no-store\r\n\r\n'
      + body,
    );
  } catch {
    // The peer may already be gone.
  }
  socket.destroy();
}

/**
 * Generic WebSocket upgrade bridge for plugin children. The host is responsible
 * for plugin lifecycle checks and framing; each plugin authorizes its own
 * upgrade request (ticket, Origin, permissions) through its registered handler.
 */
export function attachPluginWebSockets(server: Server, services: CoreServices): Attachment {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 });
  const sockets = new Map<string, { ws: WebSocket; plugin: string }>();
  let sequence = 0;
  let closed = false;

  const transport: PluginWebSocketTransport = {
    closePlugin(name, code = 1001, reason = 'PLUGIN_STOPPED') {
      for (const [id, entry] of sockets) {
        if (entry.plugin !== name) continue;
        sockets.delete(id);
        try {
          entry.ws.close(code, reason);
        } catch {
          entry.ws.terminate();
        }
        const timer = setTimeout(() => {
          if (entry.ws.readyState !== 3) entry.ws.terminate();
        }, 500);
        timer.unref?.();
      }
    },
    sendToClient(name, id, data, isBinary) {
      const entry = sockets.get(id);
      if (!entry || entry.plugin !== name || entry.ws.readyState !== 1) return;
      try {
        if (isBinary) entry.ws.send(Buffer.from(data, 'base64'), { binary: true });
        else entry.ws.send(data);
      } catch {
        // The socket may close between the state check and send.
      }
    },
    closeClient(name, id, code, reason) {
      const entry = sockets.get(id);
      if (!entry || entry.plugin !== name) return;
      try {
        entry.ws.close(code, String(reason || '').slice(0, 123));
      } catch {
        entry.ws.terminate();
      }
    },
  };
  services.plugins.setWebSocketTransport(transport);

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://cloudbox.invalid');
    } catch {
      return;
    }
    if (!url.pathname.startsWith(PLUGIN_WS_PREFIX)) return;

    const rest = url.pathname.slice(PLUGIN_WS_PREFIX.length);
    const slash = rest.indexOf('/');
    const name = slash === -1 ? rest : rest.slice(0, slash);
    const relative = slash === -1 ? '/' : rest.slice(slash);
    if (!PLUGIN_NAME.test(name)) {
      rejectUpgrade(socket, 404, 'PLUGIN_WEBSOCKET_NOT_FOUND', '插件 WebSocket 路由不存在');
      return;
    }

    if (!services.plugins.isRunning(name)) {
      rejectUpgrade(socket, 503, 'PLUGIN_NOT_RUNNING', '插件未启用或未运行');
      return;
    }

    const rawSocket = req.socket as IncomingMessage['socket'] & {
      realIp?: string;
      _parent?: { realIp?: string };
    };
    const remoteIp = rawSocket.realIp ?? rawSocket._parent?.realIp ?? rawSocket.remoteAddress ?? null;
    const originHeader = req.headers.origin;
    const query: Record<string, string> = {};
    for (const [key, value] of url.searchParams) {
      if (!(key in query)) query[key] = value;
    }
    const meta: PluginWebSocketMeta = {
      path: relative,
      origin: typeof originHeader === 'string' && originHeader !== '' ? originHeader : null,
      ip: remoteIp,
      query,
      secure: Boolean((req.socket as IncomingMessage['socket'] & { encrypted?: boolean }).encrypted),
      host: typeof req.headers.host === 'string' ? req.headers.host : null,
    };

    void (async () => {
      const decision = await services.plugins.authorizeWebSocket(name, relative, meta).catch(() => ({
        ok: false, status: 403, code: 'PLUGIN_WEBSOCKET_DENIED', message: '插件拒绝 WebSocket 连接',
      }));
      if (!decision.ok) {
        rejectUpgrade(socket, decision.status, decision.code, decision.message);
        return;
      }
      // The plugin may have been disabled while authorization was in flight.
      if (!services.plugins.isRunning(name) || socket.destroyed) {
        rejectUpgrade(socket, 503, 'PLUGIN_NOT_RUNNING', '插件未启用或未运行');
        return;
      }
      try {
        wss.handleUpgrade(req, socket, head, (ws) => {
          const id = `ws-${Date.now()}-${sequence++}`;
          sockets.set(id, { ws, plugin: name });
          if (!services.plugins.openWebSocket(name, id, relative, meta)) {
            sockets.delete(id);
            ws.close(1011, 'PLUGIN_NOT_RUNNING');
            return;
          }
          ws.on('message', (data, isBinary) => {
            if (isBinary) {
              const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
              services.plugins.sendWebSocketMessage(name, id, bytes.toString('base64'), true);
            } else {
              const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
              services.plugins.sendWebSocketMessage(name, id, text, false);
            }
          });
          ws.on('close', (code, reason) => {
            if (!sockets.has(id)) return;
            sockets.delete(id);
            services.plugins.closeWebSocket(name, id, code, reason.toString().slice(0, 123));
          });
          ws.on('error', () => {
            // 'close' follows and releases the plugin-side connection.
          });
        });
      } catch {
        socket.destroy();
      }
    })();
  };

  server.on('upgrade', onUpgrade);

  return {
    close() {
      if (closed) return;
      closed = true;
      server.off('upgrade', onUpgrade);
      for (const entry of sockets.values()) entry.ws.terminate();
      sockets.clear();
      wss.close();
      if (services.plugins.getWebSocketTransport() === transport) {
        services.plugins.setWebSocketTransport(null);
      }
    },
  };
}
