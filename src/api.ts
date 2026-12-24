import type { ApiErrorBody, MigrationPlan, MigrationRun, Overview, PlanRequest } from '../shared/types';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly plan?: MigrationPlan,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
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
    const message =
      body && typeof body.error === 'string' ? body.error : `The request failed (HTTP ${response.status}).`;
    throw new ApiRequestError(message, response.status, body?.plan);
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
  getOverview: (): Promise<Overview> => request<Overview>('/api/overview'),
  getRuns: (): Promise<MigrationRun[]> => request<MigrationRun[]>('/api/migrations'),
  planMigration: (body: PlanRequest): Promise<MigrationPlan> =>
    request<MigrationPlan>('/api/migrations/plan', jsonRequest('POST', body)),
  startMigration: (body: PlanRequest): Promise<MigrationRun> =>
    request<MigrationRun>('/api/migrations', jsonRequest('POST', body)),
  cancelMigration: (id: string): Promise<MigrationRun> =>
    request<MigrationRun>(`/api/migrations/${encodeURIComponent(id)}/cancel`, jsonRequest('POST')),
};
