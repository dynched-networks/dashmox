import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { Server } from 'node:http';
import type { ConsoleSession, ConsoleTarget, ConsoleType } from '../shared/console.js';
import { SESSION_COOKIE, readCookie, type AuthManager } from './auth.js';
import { UpstreamError, errorMessage } from './errors.js';
import type { ProxmoxClient, ProxmoxWebSocketConnection } from './proxmox-client.js';
import { enc } from './util.js';
import WebSocket, { WebSocketServer, type RawData } from 'ws';

interface RawObject {
  [key: string]: unknown;
}

interface PendingConsole {
  console: ConsoleType;
  expiresAt: number;
  upstreamPath: string;
  port: number;
  ticket: string;
  user: string;
}

const SESSION_TTL_MS = 60_000;
const MAX_PENDING_SESSIONS = 64;
const MAX_CLIENT_BUFFER_BYTES = 1_000_000;
const CONSOLE_PATH = '/api/console/ws';

function asObject(value: unknown): RawObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RawObject) : {};
}

function readPort(value: unknown): number {
  const port = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UpstreamError('Proxmox did not return a valid console port.');
  }
  return port;
}

function closeReason(reason: string): string {
  const clean = reason.replace(/[\r\n]+/g, ' ').trim() || 'Console connection closed.';
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: message });
  const label =
    status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 404 ? 'Not Found' : 'Bad Request';
  socket.write(
    `HTTP/1.1 ${status} ${label}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: application/json\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Cache-Control: no-store\r\n' +
      '\r\n' +
      body,
  );
  socket.destroy();
}

function rawToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Creates short-lived, single-use console sessions. The Proxmox ticket stays on the
 * server; the browser receives only a random ID and opens a WebSocket through Dashmox.
 */
export class ConsoleManager {
  private readonly sessions = new Map<string, PendingConsole>();

  constructor(private readonly client: ProxmoxClient | null) {}

  async create(target: ConsoleTarget): Promise<ConsoleSession> {
    if (!this.client) {
      return { id: '', console: target.kind === 'qemu' ? 'vnc' : 'term', demo: true };
    }

    const base = `/nodes/${enc(target.node)}`;
    let endpoint: string;
    let body: Record<string, unknown> | undefined;
    let consoleType: ConsoleType;
    let upstreamPath: string;

    if (target.kind === 'node') {
      endpoint = `${base}/termproxy`;
      consoleType = 'term';
      upstreamPath = `${base}/vncwebsocket`;
    } else if (target.kind === 'qemu') {
      endpoint = `${base}/qemu/${target.vmid}/vncproxy`;
      body = { websocket: 1 };
      consoleType = 'vnc';
      upstreamPath = `${base}/qemu/${target.vmid}/vncwebsocket`;
    } else {
      endpoint = `${base}/lxc/${target.vmid}/termproxy`;
      consoleType = 'term';
      upstreamPath = `${base}/lxc/${target.vmid}/vncwebsocket`;
    }

    const raw = asObject(await this.client.post<unknown>(endpoint, body));
    const ticket = typeof raw.ticket === 'string' ? raw.ticket.trim() : '';
    if (!ticket) throw new UpstreamError('Proxmox did not return a console ticket.');
    const port = readPort(raw.port);
    const user = typeof raw.user === 'string' && raw.user.trim() ? raw.user.trim() : '';

    this.prune();
    const id = randomBytes(32).toString('base64url');
    const pending: PendingConsole = {
      console: consoleType,
      expiresAt: Date.now() + SESSION_TTL_MS,
      upstreamPath,
      port,
      ticket,
      user,
    };
    this.sessions.set(id, pending);
    while (this.sessions.size > MAX_PENDING_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }

    if (consoleType === 'vnc') {
      const password = typeof raw.password === 'string' && raw.password ? raw.password : ticket.slice(0, 8);
      return { id, console: consoleType, demo: false, password };
    }
    return { id, console: consoleType, demo: false };
  }

  take(id: string): PendingConsole | null {
    this.prune();
    const session = this.sessions.get(id);
    if (!session) return null;
    this.sessions.delete(id);
    return session;
  }

  connect(session: PendingConsole): Promise<ProxmoxWebSocketConnection> {
    if (!this.client) {
      return Promise.reject(new UpstreamError('Console proxy is not available in demo mode.'));
    }
    return this.client.connectWebSocket(
      session.upstreamPath,
      { port: session.port, vncticket: session.ticket },
      ['binary'],
    );
  }

  private prune(now = Date.now()): void {
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export function attachConsoleWebSockets(
  server: Server,
  auth: AuthManager,
  consoles: ConsoleManager,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 400, 'Bad console request.');
      return;
    }
    if (url.pathname !== CONSOLE_PATH) {
      rejectUpgrade(socket, 404, 'Not found.');
      return;
    }

    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (!auth.isValid(token)) {
      rejectUpgrade(socket, 401, 'Sign in required.');
      return;
    }

    // A console WebSocket must come from the same Dashmox site, not another open page.
    const origin = req.headers.origin;
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = '';
      }
      if (!originHost || originHost !== req.headers.host) {
        rejectUpgrade(socket, 403, 'Console connections must come from Dashmox.');
        return;
      }
    }

    const id = url.searchParams.get('id') ?? '';
    const pending = consoles.take(id);
    if (!pending) {
      rejectUpgrade(socket, 404, 'Console session expired. Open the console again.');
      return;
    }

    wss.handleUpgrade(req, socket, head, (client) => {
      void bridgeConsole(client, pending, consoles).catch((error) => {
        if (client.readyState === WebSocket.OPEN) client.close(1011, closeReason(errorMessage(error)));
        else client.terminate();
      });
    });
  });

  return wss;
}

async function bridgeConsole(
  client: WebSocket,
  pending: PendingConsole,
  consoles: ConsoleManager,
): Promise<void> {
  let upstream: WebSocket | null = null;
  let closed = false;
  let ready = false;
  let bufferedBytes = 0;
  const clientQueue: Array<{ data: RawData; isBinary: boolean }> = [];
  let termBuffered = Buffer.alloc(0);
  let okTimer: NodeJS.Timeout | null = null;

  const clearOkTimer = (): void => {
    if (okTimer) {
      clearTimeout(okTimer);
      okTimer = null;
    }
  };

  const sendClient = (data: RawData | Buffer, isBinary: boolean): void => {
    if (client.readyState !== WebSocket.OPEN) return;
    client.send(data, { binary: isBinary });
  };

  const closeUpstream = (): void => {
    if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
      upstream.close(1000);
    }
  };

  const flushClientQueue = (): void => {
    if (!upstream || upstream.readyState !== WebSocket.OPEN) return;
    for (const item of clientQueue.splice(0)) {
      upstream.send(item.data, { binary: item.isBinary });
    }
    bufferedBytes = 0;
  };

  const finish = (code: number, reason?: string): void => {
    if (closed) return;
    closed = true;
    clearOkTimer();
    if (client.readyState === WebSocket.OPEN) client.close(code, reason ? closeReason(reason) : undefined);
    else if (client.readyState === WebSocket.CONNECTING) client.terminate();
    closeUpstream();
  };

  // Attach the browser listeners before waiting for Proxmox. Browser messages that
  // arrive during the connect are queued, and a browser close closes the upstream socket.
  client.on('message', (data, isBinary) => {
    if (closed) return;
    if (ready && upstream && upstream.readyState === WebSocket.OPEN) {
      upstream.send(data, { binary: isBinary });
      return;
    }
    const size = rawToBuffer(data).length;
    if (bufferedBytes + size > MAX_CLIENT_BUFFER_BYTES) {
      finish(1011, 'Console input buffer is full.');
      return;
    }
    bufferedBytes += size;
    clientQueue.push({ data, isBinary });
  });

  client.on('close', () => {
    if (closed) return;
    closed = true;
    clearOkTimer();
    closeUpstream();
  });

  client.on('error', () => {
    finish(1011);
    if (upstream) upstream.terminate();
  });

  let connection: ProxmoxWebSocketConnection;
  try {
    connection = await consoles.connect(pending);
    connection.stopBuffering();
  } catch (error) {
    finish(1011, errorMessage(error));
    return;
  }
  const socket = connection.socket;
  upstream = socket;

  if (closed || client.readyState !== WebSocket.OPEN) {
    // The browser went away while Proxmox was connecting. Do not keep the upstream socket open.
    closed = true;
    closeUpstream();
    return;
  }

  const handleUpstreamMessage = (data: RawData, isBinary: boolean): void => {
    if (closed) return;
    if (ready) {
      sendClient(data, pending.console === 'term' ? true : isBinary);
      return;
    }
    if (pending.console !== 'term') {
      sendClient(data, isBinary);
      return;
    }
    // The terminal proxy opens with "OK" before any shell output.
    const chunk = rawToBuffer(data);
    termBuffered = Buffer.concat([termBuffered, chunk]);
    if (termBuffered.length < 2) return;
    if (termBuffered[0] !== 0x4f || termBuffered[1] !== 0x4b) {
      finish(1011, 'Proxmox did not accept the terminal session.');
      return;
    }
    const rest = termBuffered.subarray(2);
    termBuffered = Buffer.alloc(0);
    ready = true;
    clearOkTimer();
    flushClientQueue();
    if (rest.length > 0) sendClient(rest, true);
  };

  socket.on('message', handleUpstreamMessage);
  socket.on('close', () => {
    if (closed) return;
    closed = true;
    clearOkTimer();
    if (client.readyState === WebSocket.OPEN) client.close(1000);
  });
  socket.on('error', (error) => {
    finish(1011, error.message || 'Console connection lost.');
  });

  for (const message of connection.bufferedMessages) handleUpstreamMessage(message.data, message.isBinary);
  if (closed) return;

  if (pending.console === 'term') {
    if (!pending.user) {
      finish(1011, 'Proxmox did not return a console user.');
      return;
    }
    okTimer = setTimeout(() => {
      finish(1011, 'Proxmox did not answer the terminal session.');
    }, 10_000);
    socket.send(`${pending.user}:${pending.ticket}\n`);
  } else {
    ready = true;
    flushClientQueue();
  }
}
