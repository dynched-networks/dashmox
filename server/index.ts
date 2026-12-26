import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { validateConsoleTargetInput } from '../shared/console.js';
import { deleteGuestBlockers } from '../shared/deletions.js';
import { normalizeClusterName, validateClusterNodeSettingsInput } from '../shared/settings.js';
import { snapshotDeleteBlockers } from '../shared/snapshots.js';
import type {
  DeleteGuestsResponse,
  DeleteSnapshotsResponse,
  GuestDeleteOutcome,
  HostMigrationJob,
  HostMigrationRun,
  MigrationJob,
  MigrationRun,
  SnapshotDeleteOutcome,
} from '../shared/types.js';
import {
  AuthManager,
  LoginThrottle,
  SESSION_COOKIE,
  isSecureRequest,
  readCookie,
  requireSession,
} from './auth.js';
import { loadConfig, type AppConfig } from './config.js';
import { ConsoleManager, attachConsoleWebSockets } from './console.js';
import { activeRunVmIds, normalizeDeleteVmIds } from './deletions.js';
import { DemoEngine } from './demo.js';
import type { StorageEngine } from './engine.js';
import { ApiError, ProxmoxHttpError, UpstreamError, errorMessage } from './errors.js';
import {
  buildHostMigrationPlan,
  buildPlan,
  normalizeHostMigrationRequest,
  normalizePlanRequest,
} from './planner.js';
import { ProxmoxClient } from './proxmox-client.js';
import { ProxmoxEngine } from './proxmox.js';
import { MigrationRunner } from './runner.js';
import { normalizeSnapshotDeleteTargets } from './snapshots.js';
import { SettingsConflictError, SettingsStore } from './settings.js';
import { RunStore } from './store.js';

let config: AppConfig;
try {
  config = loadConfig();
} catch (error) {
  console.error(`Dashmox configuration error: ${errorMessage(error)}`);
  process.exit(1);
}

function createEngine(cfg: AppConfig, client: ProxmoxClient | null): StorageEngine {
  if (cfg.mode === 'demo' || !cfg.proxmox || !client) return new DemoEngine();
  return new ProxmoxEngine(client);
}

const app = express();
const auth = new AuthManager(config.adminPassword);
const loginThrottle = new LoginThrottle();
const proxmoxClient =
  config.mode === 'live' && config.proxmox ? new ProxmoxClient(config.proxmox) : null;
const engine = createEngine(config, proxmoxClient);
const consoles = new ConsoleManager(proxmoxClient);
const store = new RunStore(
  config.mode === 'live' ? path.join(config.dataDir, 'dashmox.json') : null,
);
const settingsStore = new SettingsStore(
  config.mode === 'live' ? path.join(config.dataDir, 'settings.json') : null,
);
const runner = new MigrationRunner(engine, store);

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
// Mark every API response, including parser and gate errors, as non-cacheable.
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const jsonBody = express.json({ limit: '256kb' });

// Public routes: health for container checks, plus the sign-in/out endpoints.
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: config.mode, time: new Date().toISOString() });
});

app.post('/api/auth/login', jsonBody, (req, res) => {
  const clientKey = req.socket.remoteAddress ?? 'unknown';
  const lockedMs = loginThrottle.lockedFor(clientKey);
  if (lockedMs > 0) {
    const minutes = Math.max(1, Math.ceil(lockedMs / 60_000));
    res.setHeader('Retry-After', String(Math.ceil(lockedMs / 1000)));
    res.status(429).json({
      error: `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    });
    return;
  }

  const body = req.body as { password?: unknown } | undefined;
  const password = body?.password;
  if (typeof password !== 'string' || password.length === 0) {
    res.status(400).json({ error: 'Enter the admin password.' });
    return;
  }
  if (!auth.verifyPassword(password)) {
    loginThrottle.recordFailure(clientKey);
    res.status(401).json({ error: 'Incorrect password.' });
    return;
  }

  loginThrottle.clear(clientKey);
  const session = auth.createSession();
  res.cookie(SESSION_COOKIE, session.value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/',
    maxAge: session.maxAgeMs,
  });
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  auth.revoke(readCookie(req.headers.cookie, SESSION_COOKIE));
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/',
  });
  res.json({ ok: true });
});

// Every other API route needs a valid session. Check the session before reading
// the request body so unauthenticated calls always get 401.
app.use('/api', requireSession(auth));
app.use('/api', jsonBody);

app.get('/api/overview', async (_req, res) => {
  const overview = await engine.getOverview();
  try {
    // Clear acknowledgements for nodes that are online again. A failed write
    // keeps the saved settings; the next overview read tries again.
    settingsStore.noteNodeStatuses(
      overview.clusterName,
      overview.nodes.map((node) => ({ node: node.node, status: node.status })),
    );
  } catch (error) {
    console.error(`Dashmox could not update node acknowledgements: ${errorMessage(error)}`);
  }
  res.json(overview);
});

app.get('/api/settings', (req, res) => {
  const cluster = normalizeClusterName(req.query.cluster);
  if (!cluster) throw new ApiError(400, 'Add the cluster name to the settings request.');
  res.json(settingsStore.get(cluster));
});

app.put('/api/settings', (req, res) => {
  const result = validateClusterNodeSettingsInput(req.body);
  if ('error' in result) throw new ApiError(400, result.error);
  try {
    res.json(settingsStore.replace(result.settings.cluster, result.settings.acknowledgedOfflineNodes, result.revision));
  } catch (error) {
    if (error instanceof SettingsConflictError) {
      throw new ApiError(409, 'Node settings changed in another browser. Reload the settings and try again.');
    }
    throw new ApiError(500, 'Dashmox could not save node settings. Check that the data folder is writable.');
  }
});

app.post('/api/vms/delete', async (req, res) => {
  const body = req.body as { vmIds?: unknown } | undefined;
  const vmIds = normalizeDeleteVmIds(body?.vmIds);
  // Always re-read cluster state, then block the whole request when any guest cannot be deleted.
  const facts = await engine.collectDeleteFacts(vmIds);
  const activeVmIds = activeRunVmIds(store.all());
  const blockers = facts.flatMap((fact) => deleteGuestBlockers(fact, activeVmIds.has(fact.vmid)));
  if (blockers.length > 0) {
    res.status(409).json({
      error: `Delete blocked: ${blockers[0]}`,
      blockers,
    });
    return;
  }
  // Delete one guest at a time. A failed guest does not stop the remaining deletes.
  const results: GuestDeleteOutcome[] = [];
  for (const fact of facts) {
    results.push(await engine.deleteGuest(fact));
  }
  const response: DeleteGuestsResponse = { results };
  res.json(response);
});

app.get('/api/snapshots', async (_req, res) => {
  res.json(await engine.collectSnapshots());
});

app.post('/api/snapshots/delete', async (req, res) => {
  const targets = normalizeSnapshotDeleteTargets(req.body);
  // Always re-read cluster state, then block the whole request when any snapshot cannot be deleted.
  const facts = await engine.collectSnapshotDeleteFacts(targets);
  const activeVmIds = activeRunVmIds(store.all());
  const blockers = facts.flatMap((fact) => snapshotDeleteBlockers(fact, activeVmIds.has(fact.vmid)));
  if (blockers.length > 0) {
    res.status(409).json({
      error: `Delete blocked: ${blockers[0]}`,
      blockers,
    });
    return;
  }
  // Delete one snapshot at a time. A failed snapshot does not stop the remaining deletes.
  const results: SnapshotDeleteOutcome[] = [];
  for (const fact of facts) {
    results.push(await engine.deleteSnapshot(fact));
  }
  const response: DeleteSnapshotsResponse = { results };
  res.json(response);
});

app.post('/api/console', async (req, res) => {
  const result = validateConsoleTargetInput(req.body);
  if ('error' in result) throw new ApiError(400, result.error);
  res.json(await consoles.create(result.target));
});

app.post('/api/migrations/plan', async (req, res) => {
  const request = normalizePlanRequest(req.body);
  const facts = await engine.collectPlanFacts(request.vmIds);
  res.json(buildPlan(facts, request));
});

app.post('/api/host-migrations/plan', async (req, res) => {
  const request = normalizeHostMigrationRequest(req.body);
  const facts = await engine.collectHostPlanFacts(request.vmIds, request.targetNode);
  res.json(buildHostMigrationPlan(facts, request));
});

app.get('/api/migrations', (_req, res) => {
  res.json(store.all());
});

app.post('/api/migrations', async (req, res) => {
  const request = normalizePlanRequest(req.body);
  // Always re-read cluster state and re-run every check before creating a run.
  const facts = await engine.collectPlanFacts(request.vmIds);
  const plan = buildPlan(facts, request);
  if (!plan.canStart) {
    res.status(409).json({
      error: plan.blockers[0] ?? 'This plan has blockers and cannot start.',
      plan,
    });
    return;
  }

  const jobs: MigrationJob[] = [];
  for (const vm of plan.vms) {
    for (const disk of vm.disks) {
      if (disk.action !== 'move') continue;
      jobs.push({
        id: randomUUID(),
        vmid: vm.vmid,
        vmName: vm.name,
        node: vm.node,
        vmStatus: vm.status,
        diskKey: disk.key,
        sourceStorage: disk.sourceStorage,
        targetStorage: plan.targetStorage,
        sizeBytes: disk.sizeBytes,
        unused: disk.unused,
        status: 'queued',
        progress: null,
        message: null,
        warning: null,
        upid: null,
        error: null,
        log: null,
        startedAt: null,
        finishedAt: null,
      });
    }
  }

  const run: MigrationRun = {
    id: randomUUID(),
    kind: 'storage',
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    request: plan.request,
    targetStorage: plan.targetStorage,
    targetShared: plan.targetShared,
    status: 'queued',
    cancelRequested: false,
    totalDisks: plan.movableDisks,
    skippedDisks: plan.skippedDisks,
    totalBytes: plan.totalBytes,
    vmCount: new Set(jobs.map((job) => job.vmid)).size,
    jobs,
    warnings: plan.warnings,
    error: null,
  };

  store.add(run);
  runner.start(run);
  res.status(201).json(run);
});

app.post('/api/host-migrations', async (req, res) => {
  const request = normalizeHostMigrationRequest(req.body);
  // Always re-read cluster state and re-run every check before creating a run.
  const facts = await engine.collectHostPlanFacts(request.vmIds, request.targetNode);
  const plan = buildHostMigrationPlan(facts, request);
  if (!plan.canStart) {
    res.status(409).json({
      error: plan.blockers[0] ?? 'This plan has blockers and cannot start.',
      hostPlan: plan,
    });
    return;
  }

  const jobs: HostMigrationJob[] = [];
  for (const vm of plan.vms) {
    if (vm.action !== 'migrate') continue;
    jobs.push({
      id: randomUUID(),
      vmid: vm.vmid,
      vmName: vm.name,
      sourceNode: vm.node,
      targetNode: plan.targetNode,
      vmStatus: vm.status,
      diskCount: vm.disks.length,
      totalBytes: vm.totalBytes,
      sharedStorages: [...new Set(vm.disks.map((disk) => disk.sourceStorage))],
      status: 'queued',
      progress: null,
      message: null,
      warning: null,
      upid: null,
      error: null,
      log: null,
      startedAt: null,
      finishedAt: null,
    });
  }

  const run: HostMigrationRun = {
    id: randomUUID(),
    kind: 'host',
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    request: plan.request,
    targetNode: plan.targetNode,
    status: 'queued',
    cancelRequested: false,
    vmCount: jobs.length,
    skippedVms: plan.skippedVms,
    totalDisks: plan.totalDisks,
    totalBytes: plan.totalBytes,
    jobs,
    warnings: plan.warnings,
    error: null,
  };

  store.add(run);
  runner.start(run);
  res.status(201).json(run);
});

app.get('/api/migrations/:id', (req, res) => {
  const run = store.get(req.params.id);
  if (!run) throw new ApiError(404, 'Migration run not found.');
  res.json(run);
});

app.post('/api/migrations/:id/cancel', (req, res) => {
  const run = store.get(req.params.id);
  if (!run) throw new ApiError(404, 'Migration run not found.');
  if (run.status !== 'queued' && run.status !== 'running') {
    throw new ApiError(409, 'This migration has already finished.');
  }
  const cancelled = runner.cancel(run);
  if (!cancelled) {
    if (run.status === 'queued' || run.status === 'running') {
      throw new ApiError(409, 'This migration is starting and cannot be stopped yet. Try again in a moment.');
    }
    throw new ApiError(409, 'This migration has already finished.');
  }
  res.json(run);
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

// Serve the built frontend in production (single container, single port).
const distDir = path.resolve(process.cwd(), 'dist');
const indexHtml = path.join(distDir, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

// Express 5 forwards rejected async handlers here.
app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof ApiError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError && 'body' in error) {
    res.status(400).json({ error: 'Request body must be valid JSON.' });
    return;
  }
  if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
    res.status(413).json({ error: 'Request body is too large.' });
    return;
  }
  if (error instanceof ProxmoxHttpError || error instanceof UpstreamError) {
    res.status(502).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Unexpected server error. Check the Dashmox server log.' });
});

const server = app.listen(config.port, config.host, () => {
  if (config.mode === 'demo') {
    console.log(`Dashmox is running in DEMO mode (simulated cluster) on http://${config.host}:${config.port}`);
  } else {
    console.log(
      `Dashmox is running in LIVE mode -> ${config.proxmox?.baseUrl} on http://${config.host}:${config.port}`,
    );
    if (!config.proxmox?.verifyTls) {
      console.warn('TLS certificate verification for Proxmox is OFF (PROXMOX_VERIFY_TLS=false).');
    }
  }
});

if (config.mode === 'live') {
  attachConsoleWebSockets(server, auth, consoles);
}

server.on('error', (error) => {
  console.error(`Dashmox server error: ${errorMessage(error)}`);
  process.exitCode = 1;
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
