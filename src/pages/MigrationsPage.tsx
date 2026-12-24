import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  HardDrive,
  Info,
  LoaderCircle,
  RotateCcw,
  Square,
} from 'lucide-react';
import type { MigrationJob, MigrationRun, Overview } from '../../shared/types';
import { api } from '../api';
import {
  diskFormatLabel,
  formatBandwidth,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatRelative,
  pluralize,
  shortId,
} from '../lib/format';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Meter, type MeterTone } from '../components/Meter';
import { StatusPill } from '../components/Status';
import type { ToastKind } from '../components/Toasts';

interface MigrationsPageProps {
  overview: Overview;
  runs: MigrationRun[];
  initialRunId: string | null;
  onOpenWizard: () => void;
  onPlanAgain: (vmIds: number[]) => void;
  notify: (kind: ToastKind, title: string, message?: string) => void;
}

interface JobGroup {
  vmid: number;
  vmName: string;
  node: string;
  jobs: MigrationJob[];
}

function runProgress(run: MigrationRun): number {
  if (run.jobs.length === 0) return 0;
  let sum = 0;
  for (const job of run.jobs) {
    if (job.status === 'succeeded') sum += 100;
    else if (job.status === 'running' || job.status === 'failed') sum += job.progress ?? 0;
  }
  return sum / (run.jobs.length * 100);
}

function runTone(run: MigrationRun): MeterTone {
  if (run.status === 'failed') return 'danger';
  if (run.status === 'succeeded') return 'ok';
  if (run.status === 'cancelled') return 'muted';
  return 'accent';
}

function buildJobGroups(run: MigrationRun): JobGroup[] {
  const groups = new Map<number, JobGroup>();
  for (const job of run.jobs) {
    let group = groups.get(job.vmid);
    if (!group) {
      group = { vmid: job.vmid, vmName: job.vmName, node: job.node, jobs: [] };
      groups.set(job.vmid, group);
    }
    group.jobs.push(job);
  }
  return [...groups.values()];
}

function jobFootMessage(job: MigrationJob): { text: string; tone: 'danger' | 'warn' | 'normal' } {
  if (job.error) return { text: job.error, tone: 'danger' };
  if (job.warning) {
    return { text: `${job.message ?? 'Finished with warnings.'} ${job.warning}`, tone: 'warn' };
  }
  if (job.message) return { text: job.message, tone: 'normal' };
  if (job.status === 'queued') return { text: 'Waiting for earlier disks.', tone: 'normal' };
  return { text: '', tone: 'normal' };
}

export function MigrationsPage({
  overview,
  runs,
  initialRunId,
  onOpenWizard,
  onPlanAgain,
  notify,
}: MigrationsPageProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialRunId ?? runs[0]?.id ?? null);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (initialRunId) setSelectedId(initialRunId);
  }, [initialRunId]);

  useEffect(() => {
    if (runs.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !runs.some((run) => run.id === selectedId)) {
      setSelectedId(runs[0]!.id);
    }
  }, [runs, selectedId]);

  const selected = runs.find((run) => run.id === selectedId) ?? null;
  const activeCount = runs.filter((run) => run.status === 'queued' || run.status === 'running').length;
  const succeededCount = runs.filter((run) => run.status === 'succeeded').length;
  const failedCount = runs.filter((run) => run.status === 'failed').length;
  const cancelledCount = runs.filter((run) => run.status === 'cancelled').length;

  const confirmCancel = async (): Promise<void> => {
    if (!selected || cancelling) return;
    setCancelling(true);
    try {
      await api.cancelMigration(selected.id);
      notify('info', 'Stop requested', 'Dashmox is stopping the active disk move and skipping the rest.');
    } catch (error) {
      notify('error', 'Could not stop the run', error instanceof Error ? error.message : 'Unknown error.');
    } finally {
      setCancelling(false);
      setConfirmCancelOpen(false);
    }
  };

  const jobGroups = selected ? buildJobGroups(selected) : [];
  const isActive = selected ? selected.status === 'queued' || selected.status === 'running' : false;
  const completedCount = selected ? selected.jobs.filter((job) => job.status === 'succeeded').length : 0;
  const movingCount = selected ? selected.jobs.filter((job) => job.status === 'running').length : 0;
  const queuedCount = selected ? selected.jobs.filter((job) => job.status === 'queued').length : 0;
  const failedJobs = selected ? selected.jobs.filter((job) => job.status === 'failed').length : 0;
  const unmovedCount = selected
    ? selected.jobs.filter((job) => job.status === 'skipped' || job.status === 'cancelled').length
    : 0;

  return (
    <div className="page-stack">
      <section className="page-lead page-lead--compact">
        <div>
          <span className="eyebrow">Migration history</span>
          <h2>Every move, disk by disk.</h2>
          <p>
            {overview.mode === 'demo'
              ? 'Demo runs are simulated and kept in memory until the server restarts.'
              : 'Run history is saved on the Dashmox server. Active runs keep going when you close this page.'}
          </p>
        </div>
        <div className="lead-stats">
          <div>
            <strong>{activeCount}</strong>
            <span>active</span>
          </div>
          <div>
            <strong>{succeededCount}</strong>
            <span>succeeded</span>
          </div>
          <div>
            <strong>{failedCount}</strong>
            <span>failed</span>
          </div>
          {cancelledCount > 0 && (
            <div>
              <strong>{cancelledCount}</strong>
              <span>cancelled</span>
            </div>
          )}
        </div>
      </section>

      {runs.length === 0 ? (
        <div className="panel runs-empty">
          <div className="runs-empty__art" aria-hidden="true">
            <div className="empty-vms">
              <span>VM 103</span>
              <span>VM 102</span>
              <span>VM 104</span>
            </div>
            <div className="empty-flow">
              <span />
              <ArrowRight size={18} />
            </div>
            <div className="empty-target">
              <HardDrive size={24} />
              <strong>new storage</strong>
              <small>all disks · one run</small>
            </div>
          </div>
          <h2>No storage moves yet.</h2>
          <p>
            Choose a VM or a workload group. Dashmox checks every disk, then moves them one at a time with live status.
          </p>
          <button type="button" className="btn btn--primary" onClick={onOpenWizard}>
            <ArrowLeftRight size={16} />
            Plan your first move
          </button>
        </div>
      ) : (
        <div className="migrations-layout">
          <aside className="panel runs-panel">
            <header className="runs-panel__head">
              <span className="eyebrow">Run history</span>
              <strong>{pluralize(runs.length, 'run')}</strong>
            </header>
            <div className="runs-list">
              {runs.map((run) => {
                const complete = run.jobs.filter((job) => job.status === 'succeeded').length;
                const active = run.status === 'queued' || run.status === 'running';
                return (
                  <button
                    key={run.id}
                    type="button"
                    className={`run-card ${run.id === selectedId ? 'is-selected' : ''}`}
                    onClick={() => setSelectedId(run.id)}
                    aria-current={run.id === selectedId ? 'true' : undefined}
                  >
                    <span className="run-card__top">
                      <StatusPill
                        status={run.status}
                        pulse={run.status === 'running'}
                        label={run.cancelRequested && active ? 'Stopping' : undefined}
                      />
                      <span>{formatRelative(run.createdAt)}</span>
                    </span>
                    <strong className="run-card__title">
                      {pluralize(run.vmCount, 'VM')} <span>→</span> {run.targetStorage}
                    </strong>
                    <span className="run-card__meta">
                      {pluralize(run.totalDisks, 'disk')} · {formatBytes(run.totalBytes)}
                    </span>
                    <span className="run-card__progress">
                      <Meter value={runProgress(run)} tone={runTone(run)} size="sm" label="Run progress" />
                      <small>
                        {complete}/{run.totalDisks}
                      </small>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="panel run-detail">
            {!selected ? (
              <div className="mini-empty">Select a run to see its details.</div>
            ) : (
              <>
                <header className="run-detail__head">
                  <div>
                    <span className="eyebrow">Run · {shortId(selected.id)}</span>
                    <h2>
                      {pluralize(selected.vmCount, 'VM')} → {selected.targetStorage}
                    </h2>
                  </div>
                  <div className="run-detail__actions">
                    {isActive ? (
                      <button
                        type="button"
                        className="btn btn--danger-ghost"
                        onClick={() => setConfirmCancelOpen(true)}
                        disabled={selected.cancelRequested}
                      >
                        {selected.cancelRequested ? (
                          <LoaderCircle size={14} className="spin" />
                        ) : (
                          <Square size={13} />
                        )}
                        {selected.cancelRequested ? 'Stopping…' : 'Stop run'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--soft"
                        onClick={() => onPlanAgain(selected.request.vmIds)}
                      >
                        <RotateCcw size={14} />
                        Plan again
                      </button>
                    )}
                  </div>
                </header>

                <div className="run-meta">
                  <div>
                    <span>Status</span>
                    <StatusPill
                      status={selected.status}
                      pulse={isActive}
                      label={selected.cancelRequested && isActive ? 'Stopping' : undefined}
                    />
                  </div>
                  <div>
                    <span>Started</span>
                    <b>{formatDateTime(selected.startedAt ?? selected.createdAt)}</b>
                  </div>
                  <div>
                    <span>Duration</span>
                    <b>
                      {selected.startedAt
                        ? formatDuration(selected.startedAt, isActive ? null : selected.finishedAt)
                        : 'Not started'}
                    </b>
                  </div>
                  <div>
                    <span>Source disks</span>
                    <b>{selected.request.deleteSource ? 'Delete after copy' : 'Kept as unused'}</b>
                  </div>
                  <div>
                    <span>Format</span>
                    <b>{diskFormatLabel(selected.request.format)}</b>
                  </div>
                  <div>
                    <span>Bandwidth</span>
                    <b>{formatBandwidth(selected.request.bwlimitMiB)}</b>
                  </div>
                </div>

                {isActive && (
                  <div className={`notice ${selected.cancelRequested ? 'notice--warn' : 'notice--info'}`}>
                    {selected.cancelRequested ? <LoaderCircle size={16} className="spin" /> : <LoaderCircle size={16} className="spin" />}
                    <div>
                      <strong>
                        {selected.cancelRequested
                          ? 'Stopping the run…'
                          : selected.status === 'queued'
                            ? 'Run queued.'
                            : 'Move in progress.'}
                      </strong>{' '}
                      {selected.cancelRequested
                        ? 'Dashmox is cancelling the active Proxmox task. Remaining disks will be skipped.'
                        : selected.status === 'queued'
                          ? 'Dashmox is preparing the first disk move.'
                          : 'Disks move one at a time. You can leave this page; the run continues on the Dashmox server.'}
                    </div>
                  </div>
                )}

                {selected.status === 'succeeded' && (
                  <div className="notice notice--ok">
                    <CheckCircle2 size={16} />
                    <div>
                      <strong>All disks arrived safely.</strong>{' '}
                      {selected.request.deleteSource
                        ? 'Source volumes were deleted after each verified copy.'
                        : 'Source volumes were kept on their old storage as unused disks.'}
                      {selected.skippedDisks > 0
                        ? ` ${pluralize(selected.skippedDisks, 'disk')} were already on the target.`
                        : ''}
                    </div>
                  </div>
                )}

                {selected.status === 'failed' && (
                  <div className="notice notice--danger">
                    <AlertOctagon size={16} />
                    <div>
                      <strong>Run stopped on a failure.</strong> {selected.error ?? 'One or more disks failed to move.'}{' '}
                      Any remaining disks were skipped. Check the VM and disk in Proxmox, then plan again.
                    </div>
                  </div>
                )}

                {selected.status === 'cancelled' && (
                  <div className="notice notice--warn">
                    <AlertTriangle size={16} />
                    <div>
                      <strong>Run stopped before all disks moved.</strong> Disks that finished stay on the target.
                      Remaining disks were skipped or cancelled.
                    </div>
                  </div>
                )}

                {selected.warnings.length > 0 && (
                  <details className="run-warnings">
                    <summary>
                      <AlertTriangle size={14} />
                      {pluralize(selected.warnings.length, 'plan warning')} recorded with this run
                    </summary>
                    <ul>
                      {selected.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </details>
                )}

                <div className="run-progress">
                  <div className="run-progress__head">
                    <span>Overall progress</span>
                    <strong>
                      {completedCount} / {pluralize(selected.totalDisks, 'disk')} complete
                    </strong>
                  </div>
                  <Meter
                    value={runProgress(selected)}
                    tone={runTone(selected)}
                    size="lg"
                    label="Overall migration progress"
                  />
                  <div className="run-progress__legend">
                    <span>
                      <i className="legend-dot legend-dot--ok" />
                      {completedCount} done
                    </span>
                    {movingCount > 0 && (
                      <span>
                        <i className="legend-dot legend-dot--accent" />
                        {movingCount} moving
                      </span>
                    )}
                    {failedJobs > 0 && (
                      <span>
                        <i className="legend-dot legend-dot--danger" />
                        {failedJobs} failed
                      </span>
                    )}
                    {unmovedCount > 0 && (
                      <span>
                        <i className="legend-dot legend-dot--muted" />
                        {unmovedCount} not moved
                      </span>
                    )}
                    {queuedCount > 0 && (
                      <span>
                        <i className="legend-dot legend-dot--muted" />
                        {queuedCount} queued
                      </span>
                    )}
                  </div>
                </div>

                <div className="job-groups">
                  {jobGroups.map((group) => (
                    <section className="job-group" key={group.vmid}>
                      <header className="job-group__head">
                        <div className="job-group__id">
                          <span className="job-group__avatar">{group.vmName.slice(0, 2).toUpperCase()}</span>
                          <div>
                            <strong>{group.vmName}</strong>
                            <span>
                              VM {group.vmid} · {group.node}
                            </span>
                          </div>
                        </div>
                        <span className="job-group__count">{pluralize(group.jobs.length, 'disk')}</span>
                      </header>

                      <div className="job-rows">
                        {group.jobs.map((job) => {
                          const foot = jobFootMessage(job);
                          return (
                            <div key={job.id} className={`job-row job-row--${job.status}`}>
                              <div className="job-row__main">
                                <div className="job-row__key">
                                  <span className="mono-chip">{job.diskKey}</span>
                                  {job.unused && <span className="tiny-tag">unused</span>}
                                </div>
                                <div className="job-row__route">
                                  <span>{job.sourceStorage}</span>
                                  <ArrowRight size={13} />
                                  <strong>{job.targetStorage}</strong>
                                </div>
                                <span className="job-row__size">{formatBytes(job.sizeBytes)}</span>
                                <StatusPill status={job.status} pulse={job.status === 'running'} />
                              </div>

                              {job.status === 'running' && (
                                <Meter
                                  value={job.progress !== null ? job.progress / 100 : 0}
                                  tone="accent"
                                  size="sm"
                                  indeterminate={job.progress === null}
                                  label={`${job.diskKey} progress`}
                                />
                              )}

                              {(foot.text || job.upid) && (
                                <div className="job-row__foot">
                                  {foot.text && (
                                    <span
                                      className={
                                        foot.tone === 'danger'
                                          ? 'text-danger'
                                          : foot.tone === 'warn'
                                            ? 'text-warn'
                                            : undefined
                                      }
                                    >
                                      {foot.text}
                                    </span>
                                  )}
                                  {job.upid && (
                                    <span className="job-row__upid" title={job.upid}>
                                      UPID {shortId(job.upid.replace(/^UPID:/, ''))}
                                    </span>
                                  )}
                                </div>
                              )}

                              {job.log && (
                                <details className="job-log">
                                  <summary>Show task log</summary>
                                  <pre>{job.log}</pre>
                                </details>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>

                <div className="run-detail__foot">
                  <Info size={14} />
                  <span>
                    {overview.mode === 'demo'
                      ? 'This was a simulated demo run. Restarting the Dashmox server resets the demo cluster.'
                      : 'Run events are stored on the Dashmox server. Proxmox task logs are fetched only when a task ends with a failure or warning.'}
                  </span>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={confirmCancelOpen}
        danger
        busy={cancelling}
        title="Stop this storage move?"
        body="Dashmox cancels the active disk copy and skips every disk that has not started. Disks that already finished stay on the target storage. Check Proxmox for any partial volume left by the cancelled task."
        confirmLabel="Stop run"
        cancelLabel="Keep running"
        onCancel={() => {
          if (!cancelling) setConfirmCancelOpen(false);
        }}
        onConfirm={() => void confirmCancel()}
      />
    </div>
  );
}
