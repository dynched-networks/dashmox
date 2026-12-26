import http from 'node:http';
import https from 'node:https';
import WebSocket, { type RawData } from 'ws';
import type { ProxmoxSettings } from './config.js';
import { ProxmoxHttpError, UpstreamError } from './errors.js';

type QueryValue = string | number | boolean | null | undefined;
type Query = Record<string, QueryValue>;

interface TicketData {
  ticket: string;
  CSRFPreventionToken: string;
}

interface CachedTicket {
  value: string;
  csrf: string;
  expiresAt: number;
}

export interface ProxmoxEarlyMessage {
  data: Buffer;
  isBinary: boolean;
}

export interface ProxmoxWebSocketConnection {
  socket: WebSocket;
  /** Messages that arrived in the same packet as the WebSocket upgrade. */
  bufferedMessages: ProxmoxEarlyMessage[];
  stopBuffering(): void;
}

function encodeBody(body: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') params.set(key, value ? '1' : '0');
    else params.set(key, String(value));
  }
  return params.toString();
}

function extractErrorMessage(parsed: unknown, text: string, status: number): string {
  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const pieces: string[] = [];
  if (obj && typeof obj.message === 'string' && obj.message.trim()) pieces.push(obj.message.trim());
  if (obj && obj.errors && typeof obj.errors === 'object') {
    for (const [key, value] of Object.entries(obj.errors as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      pieces.push(`${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`);
    }
  }
  if (pieces.length > 0) return pieces.join(' — ');

  if (status === 401) return 'Proxmox authentication failed (HTTP 401). Check the API token or credentials.';
  if (status === 403) return 'Proxmox denied the request (HTTP 403). Check the token permissions.';
  const trimmed = text.trim();
  if (trimmed && !trimmed.startsWith('<')) return `Proxmox API returned HTTP ${status}: ${trimmed.slice(0, 240)}`;
  return `Proxmox API returned HTTP ${status}.`;
}

/**
 * Small Proxmox VE API client using Node's HTTP(S) modules.
 * Supports API tokens (preferred) and username/password tickets.
 */
export class ProxmoxClient {
  private readonly authMode: 'token' | 'ticket';
  private ticket: CachedTicket | null = null;

  constructor(private readonly settings: ProxmoxSettings) {
    this.authMode = settings.tokenId && settings.tokenSecret ? 'token' : 'ticket';
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.request<T>('GET', path, query);
  }

  post<T>(path: string, body?: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', path, undefined, body);
  }

  delete<T>(path: string, query?: Query): Promise<T> {
    return this.request<T>('DELETE', path, query);
  }

  /** Open an authenticated WebSocket to the Proxmox API (used by console proxy sessions). */
  async connectWebSocket(
    path: string,
    query?: Query,
    protocols: string[] = ['binary'],
  ): Promise<ProxmoxWebSocketConnection> {
    const url = this.buildUrl(path, query);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const headers = await this.authHeaders('GET', path);
    const options: WebSocket.ClientOptions = {
      headers,
      handshakeTimeout: 20_000,
      ...(url.protocol === 'wss:' ? { rejectUnauthorized: this.settings.verifyTls } : {}),
    };
    return new Promise<ProxmoxWebSocketConnection>((resolve, reject) => {
      let settled = false;
      let socket: WebSocket;
      const bufferedMessages: ProxmoxEarlyMessage[] = [];
      const capture = (data: RawData, isBinary: boolean): void => {
        const buffer = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        bufferedMessages.push({ data: buffer, isBinary });
      };
      try {
        socket = new WebSocket(url, protocols, options);
      } catch (error) {
        reject(new UpstreamError(`Could not start the Proxmox console connection: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      // Capture data that Proxmox sends in the same packet as the 101 upgrade response.
      socket.on('message', capture);
      const onOpen = (): void => {
        if (settled) return;
        settled = true;
        socket.off('error', onError);
        // Keep a listener on the socket until the console relay takes over, so an immediate error is not unhandled.
        socket.on('error', () => {});
        resolve({
          socket,
          bufferedMessages,
          stopBuffering: () => socket.off('message', capture),
        });
      };
      const onError = (error: Error): void => {
        if (settled) return;
        settled = true;
        socket.off('open', onOpen);
        socket.off('message', capture);
        socket.terminate();
        reject(new UpstreamError(`Could not open the Proxmox console connection: ${error.message}`));
      };
      socket.once('open', onOpen);
      socket.once('error', onError);
    });
  }

  private async authHeaders(method: string, path: string): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    if (path.startsWith('/access/')) return headers;
    if (this.authMode === 'token') {
      headers.Authorization = `PVEAPIToken=${this.settings.tokenId}=${this.settings.tokenSecret}`;
    } else {
      if (!this.ticket || Date.now() > this.ticket.expiresAt) await this.login();
      headers.Cookie = `PVEAuthCookie=${this.ticket!.value}`;
      if (method !== 'GET') headers.CSRFPreventionToken = this.ticket!.csrf;
    }
    return headers;
  }

  private buildUrl(path: string, query?: Query): URL {
    let url: URL;
    try {
      url = new URL(`${this.settings.baseUrl}/api2/json${path}`);
    } catch {
      throw new UpstreamError(`Invalid Proxmox API URL for "${path}".`);
    }
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        url.searchParams.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
      }
    }
    return url;
  }

  private async request<T>(
    method: string,
    path: string,
    query?: Query,
    body?: Record<string, unknown>,
    allowRetry = true,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(await this.authHeaders(method, path)),
    };

    try {
      return await this.raw<T>(method, path, query, body, headers);
    } catch (error) {
      if (
        allowRetry &&
        this.authMode === 'ticket' &&
        !path.startsWith('/access/') &&
        error instanceof ProxmoxHttpError &&
        error.status === 401
      ) {
        this.ticket = null;
        return this.request<T>(method, path, query, body, false);
      }
      throw error;
    }
  }

  private async login(): Promise<void> {
    if (!this.settings.username || !this.settings.password) {
      throw new UpstreamError('Proxmox username and password are missing.');
    }
    let data: TicketData;
    try {
      data = await this.raw<TicketData>(
        'POST',
        '/access/ticket',
        undefined,
        { username: this.settings.username, password: this.settings.password },
        { Accept: 'application/json' },
      );
    } catch (error) {
      if (error instanceof ProxmoxHttpError && error.status === 401) {
        throw new UpstreamError(
          'Proxmox login failed (HTTP 401). Check PROXMOX_USER and PROXMOX_PASSWORD. If two-factor auth is enabled, use an API token instead.',
        );
      }
      throw error;
    }
    if (!data?.ticket || !data?.CSRFPreventionToken) {
      throw new UpstreamError('Proxmox login did not return a ticket. Use an API token, especially if two-factor auth is enabled.');
    }
    this.ticket = {
      value: data.ticket,
      csrf: data.CSRFPreventionToken,
      expiresAt: Date.now() + 90 * 60 * 1000,
    };
  }

  private raw<T>(
    method: string,
    path: string,
    query: Query | undefined,
    body: Record<string, unknown> | undefined,
    headers: Record<string, string>,
  ): Promise<T> {
    let url: URL;
    try {
      url = this.buildUrl(path, query);
    } catch (error) {
      return Promise.reject(error);
    }

    const payload = body ? encodeBody(body) : undefined;
    const requestHeaders: Record<string, string> = { ...headers };
    if (payload !== undefined) {
      requestHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      requestHeaders['Content-Length'] = String(Buffer.byteLength(payload));
    }

    const options: https.RequestOptions = {
      method,
      headers: requestHeaders,
      timeout: 25_000,
      ...(url.protocol === 'https:' ? { rejectUnauthorized: this.settings.verifyTls } : {}),
    };

    return new Promise<T>((resolve, reject) => {
      const send = url.protocol === 'http:' ? http.request : https.request;
      let req: http.ClientRequest;
      try {
        req = send(url, options, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer | string) => {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown = null;
            try {
              parsed = text ? JSON.parse(text) : null;
            } catch {
              parsed = null;
            }
            const status = res.statusCode ?? 0;
            if (status >= 400) {
              reject(new ProxmoxHttpError(status, extractErrorMessage(parsed, text, status)));
              return;
            }
            if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) {
              reject(new UpstreamError(`Proxmox returned an unexpected response (HTTP ${status}).`));
              return;
            }
            resolve((parsed as { data: T }).data);
          });
        });
      } catch (error) {
        reject(new UpstreamError(`Could not start a request to Proxmox: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }

      req.on('timeout', () => {
        req.destroy(new Error('The request timed out.'));
      });
      req.on('error', (error: NodeJS.ErrnoException) => {
        const tlsHint =
          /cert|tls|self.signed|unable to verify/i.test(error.message) && this.settings.verifyTls
            ? ' For a self-signed Proxmox certificate, set PROXMOX_VERIFY_TLS=false.'
            : '';
        reject(new UpstreamError(`Could not reach Proxmox at ${url.origin}: ${error.message}.${tlsHint}`));
      });

      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }
}
