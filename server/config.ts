import path from 'node:path';
import type { Mode } from '../shared/types.js';

export interface ProxmoxSettings {
  baseUrl: string;
  verifyTls: boolean;
  tokenId: string | null;
  tokenSecret: string | null;
  username: string | null;
  password: string | null;
}

export interface AppConfig {
  mode: Mode;
  port: number;
  host: string;
  dataDir: string;
  adminPassword: string;
  proxmox: ProxmoxSettings | null;
}

function isTrue(value: string | undefined): boolean {
  return ['true', '1', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
}

function parsePort(value: string | undefined): number {
  if (!value || !value.trim()) return 8787;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535 (received "${value}").`);
  }
  return port;
}

export function normalizeProxmoxUrl(raw: string): string {
  let input = raw.trim();
  if (!input) throw new Error('PROXMOX_HOST is empty.');
  const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  if (!hadScheme) input = `https://${input}`;

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error(`PROXMOX_HOST is not a valid URL or host name ("${raw}").`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('PROXMOX_HOST must use https:// or http://.');
  }
  if (!url.hostname) throw new Error('PROXMOX_HOST must include a host name.');
  // A bare host such as "pve.local" defaults to the Proxmox API port.
  if (!hadScheme && !url.port) url.port = '8006';
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawMode = (env.DEMO_MODE ?? '').trim().toLowerCase();
  const hasHost = Boolean(env.PROXMOX_HOST?.trim());

  let mode: Mode;
  if (['true', '1', 'demo'].includes(rawMode)) {
    mode = 'demo';
  } else if (['false', '0', 'live'].includes(rawMode)) {
    mode = 'live';
  } else if (rawMode === '') {
    // With no explicit mode, a configured Proxmox host means live mode.
    mode = hasHost ? 'live' : 'demo';
  } else {
    throw new Error(`DEMO_MODE must be true or false (received "${env.DEMO_MODE}").`);
  }

  const adminPassword = env.DASHMOX_ADMIN_PASSWORD ?? '';
  if (!adminPassword.trim()) {
    throw new Error('DASHMOX_ADMIN_PASSWORD is required. Set the admin password for the Dashmox login.');
  }
  if (adminPassword.length < 8) {
    throw new Error('DASHMOX_ADMIN_PASSWORD must be at least 8 characters.');
  }

  const base: AppConfig = {
    mode,
    port: parsePort(env.PORT),
    host: env.HOST?.trim() || '0.0.0.0',
    dataDir: env.DATA_DIR?.trim() || path.resolve(process.cwd(), 'data'),
    adminPassword,
    proxmox: null,
  };

  if (mode === 'demo') return base;

  if (!hasHost) {
    throw new Error('PROXMOX_HOST is required when DEMO_MODE=false.');
  }

  const tokenId = env.PROXMOX_TOKEN_ID?.trim() || null;
  const tokenSecret = env.PROXMOX_TOKEN_SECRET?.trim() || null;
  const username = env.PROXMOX_USER?.trim() || null;
  const password = env.PROXMOX_PASSWORD ?? null;

  const hasToken = Boolean(tokenId && tokenSecret);
  const hasLogin = Boolean(username && password);
  if (!hasToken && !hasLogin) {
    throw new Error(
      'Live mode needs either PROXMOX_TOKEN_ID + PROXMOX_TOKEN_SECRET, or PROXMOX_USER + PROXMOX_PASSWORD.',
    );
  }
  if ((tokenId && !tokenSecret) || (!tokenId && tokenSecret)) {
    throw new Error('Set both PROXMOX_TOKEN_ID and PROXMOX_TOKEN_SECRET.');
  }
  if (tokenId && !tokenId.includes('!')) {
    throw new Error('PROXMOX_TOKEN_ID must use the format user@realm!token-name.');
  }

  return {
    ...base,
    proxmox: {
      baseUrl: normalizeProxmoxUrl(env.PROXMOX_HOST ?? ''),
      verifyTls: isTrue(env.PROXMOX_VERIFY_TLS),
      tokenId,
      tokenSecret,
      username,
      password,
    },
  };
}
