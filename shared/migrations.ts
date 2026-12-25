/** Default number of VMs that move at the same time in one run. */
export const DEFAULT_MIGRATION_CONCURRENCY = 1;

/** Upper limit for the number of VMs that move at the same time in one run. */
export const MAX_MIGRATION_CONCURRENCY = 8;

/** Error text for an invalid migration concurrency value. */
export const MIGRATION_CONCURRENCY_ERROR = `concurrency must be a whole number from ${DEFAULT_MIGRATION_CONCURRENCY} to ${MAX_MIGRATION_CONCURRENCY}.`;

/**
 * Parse a migration concurrency value. A missing or blank value uses the
 * default (1). Returns null when the value is present but not a whole number
 * from 1 to 8.
 */
export function parseMigrationConcurrency(value: unknown): number | null {
  if (value === undefined || value === null) return DEFAULT_MIGRATION_CONCURRENCY;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return DEFAULT_MIGRATION_CONCURRENCY;
    if (!/^\d+$/.test(trimmed)) return null;
    value = Number(trimmed);
  }
  if (typeof value !== 'number') return null;
  if (
    !Number.isInteger(value) ||
    value < DEFAULT_MIGRATION_CONCURRENCY ||
    value > MAX_MIGRATION_CONCURRENCY
  ) {
    return null;
  }
  return value;
}

/** Concurrency for a saved run. Old runs without the field move VMs one at a time. */
export function storedMigrationConcurrency(value: unknown): number {
  return parseMigrationConcurrency(value) ?? DEFAULT_MIGRATION_CONCURRENCY;
}
