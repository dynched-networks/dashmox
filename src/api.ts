import type { ConsoleSession, ConsoleTarget } from '../shared/console';
import type { ClusterNodeSettings, ClusterNodeSettingsRecord } from '../shared/settings';
import type {
  ApiErrorBody,
  DeleteGuestsResponse,
  DeleteSnapshotsResponse,
  HostMigrationPlan,
  HostMigrationRequest,
  MigrationPlan,
  MigrationRun,
  Overview,
  PlanRequest,
  SnapshotDeleteTarget,
  SnapshotListResult,
} from '../shared/types';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly plan?: MigrationPlan,
    public readonly hostPlan?: HostMigrationPlan,
    public readonly blockers?: string[],
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

/** Called when a protected API request gets HTTP 401. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

async function request<T>(url: string, init?: RequestInit, skipUnauthorized = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiRequestError('Could not reach the Dashmox server. Check that it is running.', 0);
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const body = payload as Partial<ApiErrorBody> | null;
    if (response.status === 401 && !skipUnauthorized) unauthorizedHandler?.();
    const message =
      body && typeof body.error === 'string' ? body.error : `The request failed (HTTP ${response.status}).`;
    throw new ApiRequestError(message, response.status, body?.plan, body?.hostPlan, body?.blockers);
  }
  return payload as T;
}

function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

export const api = {
  login: (password: string): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>('/api/auth/login', jsonRequest('POST', { password }), true),
  logout: (): Promise<{ ok: boolean }> =>
    request<{ ok: boolean }>('/api/auth/logout', jsonRequest('POST'), true),
  getOverview: (): Promise<Overview> => request<Overview>('/api/overview'),
  getSettings: (cluster: string): Promise<ClusterNodeSettingsRecord> =>
    request<ClusterNodeSettingsRecord>(`/api/settings?cluster=${encodeURIComponent(cluster)}`),
  updateSettings: (settings: ClusterNodeSettings, revision: number | null): Promise<ClusterNodeSettingsRecord> =>
    request<ClusterNodeSettingsRecord>(
      '/api/settings',
      jsonRequest('PUT', {
        cluster: settings.cluster,
        acknowledgedOfflineNodes: settings.acknowledgedOfflineNodes,
        revision,
      }),
    ),
  deleteGuests: (vmIds: number[]): Promise<DeleteGuestsResponse> =>
    request<DeleteGuestsResponse>('/api/vms/delete', jsonRequest('POST', { vmIds })),
  getSnapshots: (): Promise<SnapshotListResult> => request<SnapshotListResult>('/api/snapshots'),
  deleteSnapshots: (snapshots: SnapshotDeleteTarget[]): Promise<DeleteSnapshotsResponse> =>
    request<DeleteSnapshotsResponse>('/api/snapshots/delete', jsonRequest('POST', { snapshots })),
  createConsole: (target: ConsoleTarget): Promise<ConsoleSession> =>
    request<ConsoleSession>('/api/console', jsonRequest('POST', target)),
  getRuns: (): Promise<MigrationRun[]> => request<MigrationRun[]>('/api/migrations'),
  planMigration: (body: PlanRequest): Promise<MigrationPlan> =>
    request<MigrationPlan>('/api/migrations/plan', jsonRequest('POST', body)),
  startMigration: (body: PlanRequest): Promise<MigrationRun> =>
    request<MigrationRun>('/api/migrations', jsonRequest('POST', body)),
  planHostMigration: (body: HostMigrationRequest): Promise<HostMigrationPlan> =>
    request<HostMigrationPlan>('/api/host-migrations/plan', jsonRequest('POST', body)),
  startHostMigration: (body: HostMigrationRequest): Promise<MigrationRun> =>
    request<MigrationRun>('/api/host-migrations', jsonRequest('POST', body)),
  cancelMigration: (id: string): Promise<MigrationRun> =>
    request<MigrationRun>(`/api/migrations/${encodeURIComponent(id)}/cancel`, jsonRequest('POST')),
};
