import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, LoaderCircle, RefreshCw } from 'lucide-react';
import type { MigrationKind, MigrationRun, Overview } from '../shared/types';
import { ApiRequestError, api, setUnauthorizedHandler } from './api';
import { CustomizePanel } from './components/CustomizePanel';
import { LogoMark } from './components/Logo';
import { MigrationWizard } from './components/MigrationWizard';
import { Sidebar } from './components/Sidebar';
import { Toasts, type ToastItem, type ToastKind } from './components/Toasts';
import { Topbar } from './components/Topbar';
import { loadGroups, saveGroups, type VmGroup } from './lib/groups';
import { hashForView, viewFromHash, type View } from './lib/nav';
import { DEFAULT_PREFS, applyPrefs, loadPrefs, savePrefs, type Prefs } from './lib/prefs';
import { LoginPage } from './pages/LoginPage';
import { MigrationsPage } from './pages/MigrationsPage';
import { OverviewPage } from './pages/OverviewPage';
import { StoragePage } from './pages/StoragePage';
import { VmsPage } from './pages/VmsPage';

interface WizardSeed {
  vmIds: number[];
  kind: MigrationKind;
  nonce: number;
}

function BootScreen() {
  return (
    <div className="boot-screen">
      <div className="boot-card">
        <div className="boot-mark">
          <LogoMark size={68} />
        </div>
        <span className="brand__name boot-name">
          dashmox<span>.</span>
        </span>
        <span className="boot-cobrand">
          <span>Dynched Networks</span>
          <span className="boot-cobrand__x">×</span>
          <span>Proxmox VE</span>
        </span>
        <p>Reading cluster state…</p>
        <div className="boot-bars" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}

interface ErrorScreenProps {
  message: string;
  onRetry: () => void;
}

function ErrorScreen({ message, onRetry }: ErrorScreenProps) {
  return (
    <div className="boot-screen">
      <div className="boot-card boot-card--error">
        <div className="boot-mark">
          <LogoMark size={60} />
        </div>
        <span className="eyebrow">Connection problem</span>
        <h1>Could not load the cluster.</h1>
        <p>{message}</p>
        <button type="button" className="btn btn--primary" onClick={onRetry}>
          <RefreshCw size={15} />
          Try again
        </button>
        <small>
          Check that the Dashmox server is running. In live mode, check PROXMOX_HOST and the token or login values in the
          server configuration.
        </small>
      </div>
    </div>
  );
}

export default function App() {
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [view, setView] = useState<View>(() => viewFromHash());
  const [auth, setAuth] = useState<'checking' | 'in' | 'out'>('checking');
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [runs, setRuns] = useState<MigrationRun[]>([]);
  const [groups, setGroups] = useState<VmGroup[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [wizardSeed, setWizardSeed] = useState<WizardSeed | null>(null);
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const authEpoch = useRef(0);
  const overviewRef = useRef<Overview | null>(null);
  const overviewInFlight = useRef(false);
  const runsInFlight = useRef(false);
  const previousActiveRuns = useRef(false);
  const groupsModeRef = useRef<Overview['mode'] | null>(null);
  const toastCounter = useRef(0);

  useEffect(() => {
    applyPrefs(prefs);
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    const onHashChange = (): void => setView(viewFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((next: View): void => {
    if (window.location.hash !== hashForView(next)) window.location.hash = hashForView(next);
    setView(next);
  }, []);

  const dismissToast = useCallback((id: number): void => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (kind: ToastKind, title: string, message?: string): void => {
      const id = ++toastCounter.current;
      setToasts((previous) => [...previous.slice(-3), { id, kind, title, message }]);
      window.setTimeout(() => dismissToast(id), 5200);
    },
    [dismissToast],
  );

  const showLogin = useCallback((notice: string | null = null): void => {
    authEpoch.current += 1;
    overviewInFlight.current = false;
    runsInFlight.current = false;
    overviewRef.current = null;
    groupsModeRef.current = null;
    previousActiveRuns.current = false;
    setOverview(null);
    setRuns([]);
    setGroups([]);
    setBootError(null);
    setRefreshError(null);
    setRefreshing(false);
    setCustomizeOpen(false);
    setWizardSeed(null);
    setFocusRunId(null);
    setToasts([]);
    setLoginNotice(notice);
    setAuth('out');
  }, []);

  const refreshOverview = useCallback(
    async (quiet = false, bootCheck = false): Promise<void> => {
      if (overviewInFlight.current) return;
      const epoch = authEpoch.current;
      overviewInFlight.current = true;
      if (!quiet) setRefreshing(true);
      try {
        const data = await api.getOverview();
        if (epoch !== authEpoch.current) return;
        overviewRef.current = data;
        setOverview(data);
        setBootError(null);
        setRefreshError(null);
        if (bootCheck) setAuth('in');
      } catch (error) {
        if (epoch !== authEpoch.current) return;
        if (error instanceof ApiRequestError && error.status === 401) {
          showLogin(bootCheck ? null : 'Your session ended. Sign in again.');
          return;
        }
        const message = error instanceof Error ? error.message : 'Could not load cluster data.';
        if (bootCheck) setBootError(message);
        else if (overviewRef.current) setRefreshError(message);
      } finally {
        if (epoch === authEpoch.current) {
          overviewInFlight.current = false;
          setRefreshing(false);
        }
      }
    },
    [showLogin],
  );

  const refreshRuns = useCallback(async (): Promise<void> => {
    if (runsInFlight.current) return;
    const epoch = authEpoch.current;
    runsInFlight.current = true;
    try {
      const data = await api.getRuns();
      if (epoch !== authEpoch.current) return;
      setRuns(data);
    } catch {
      // Run polling is best-effort. The next poll retries while a run is active.
    } finally {
      if (epoch === authEpoch.current) runsInFlight.current = false;
    }
  }, []);

  // Check the session once at startup.
  useEffect(() => {
    void refreshOverview(false, true);
  }, [refreshOverview]);

  // Load runs and refresh overview while signed in.
  useEffect(() => {
    if (auth !== 'in') return;
    void refreshRuns();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshOverview(true);
    }, 15_000);
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') void refreshOverview(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [auth, refreshOverview, refreshRuns]);

  // Any protected request that gets HTTP 401 sends the user back to the login page.
  useEffect(() => {
    if (auth !== 'in') return;
    setUnauthorizedHandler(() => {
      showLogin('Your session ended. Sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, [auth, showLogin]);

  // Load saved groups once the server mode is known.
  const mode = overview?.mode ?? null;
  useEffect(() => {
    if (!mode || groupsModeRef.current === mode) return;
    groupsModeRef.current = mode;
    setGroups(loadGroups(mode));
  }, [mode]);

  const hasActiveRuns = runs.some((run) => run.status === 'queued' || run.status === 'running');

  useEffect(() => {
    if (auth !== 'in' || !hasActiveRuns) return;
    const timer = window.setInterval(() => {
      void refreshRuns();
    }, 900);
    return () => window.clearInterval(timer);
  }, [auth, hasActiveRuns, refreshRuns]);

  // When the last active run finishes, read storage usage and VM state again.
  useEffect(() => {
    const wasActive = previousActiveRuns.current;
    previousActiveRuns.current = hasActiveRuns;
    if (wasActive && !hasActiveRuns && auth === 'in') void refreshOverview(true);
  }, [auth, hasActiveRuns, refreshOverview]);

  const updateGroups = useCallback((next: VmGroup[]): void => {
    setGroups(next);
    if (overviewRef.current) saveGroups(overviewRef.current.mode, next);
  }, []);

  const openWizard = useCallback((vmIds: number[] = [], kind: MigrationKind = 'storage'): void => {
    setWizardSeed({ vmIds, kind, nonce: Date.now() });
  }, []);

  const handleRunStarted = (run: MigrationRun): void => {
    setWizardSeed(null);
    setRuns((previous) => [run, ...previous.filter((item) => item.id !== run.id)]);
    setFocusRunId(run.id);
    navigate('migrations');
    if (run.kind === 'host') {
      notify('success', 'Host migration started', `${run.jobs.length} VMs queued for ${run.targetNode}.`);
    } else {
      notify('success', 'Storage move started', `${run.totalDisks} disks queued for ${run.targetStorage}.`);
    }
  };

  const handleOpenRun = (runId: string): void => {
    setFocusRunId(runId);
    navigate('migrations');
  };

  const handlePlanAgain = (vmIds: number[], kind: MigrationKind): void => {
    openWizard(vmIds, kind);
  };

  const handleSignedIn = useCallback((): void => {
    authEpoch.current += 1;
    overviewInFlight.current = false;
    runsInFlight.current = false;
    overviewRef.current = null;
    setLoginNotice(null);
    setBootError(null);
    setRefreshError(null);
    setAuth('in');
    void refreshOverview(false, true);
  }, [refreshOverview]);

  const handleSignOut = useCallback((): void => {
    void (async () => {
      try {
        await api.logout();
      } catch {
        // Clear local state even if the server cannot be reached.
      }
      showLogin(null);
    })();
  }, [showLogin]);

  if (auth === 'out') {
    return <LoginPage notice={loginNotice} onSignedIn={handleSignedIn} />;
  }
  if (!overview && bootError) {
    return (
      <ErrorScreen
        message={bootError}
        onRetry={() => {
          setBootError(null);
          void refreshOverview(false, true);
        }}
      />
    );
  }
  if (!overview) return <BootScreen />;

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        overview={overview}
        activeRuns={runs.filter((run) => run.status === 'queued' || run.status === 'running').length}
        onNavigate={navigate}
        onOpenCustomize={() => setCustomizeOpen(true)}
      />

      <div className="main-col">
        <Topbar
          view={view}
          overview={overview}
          syncedAt={overview.generatedAt}
          refreshing={refreshing}
          onRefresh={() => void refreshOverview()}
          onOpenCustomize={() => setCustomizeOpen(true)}
          onOpenWizard={() => openWizard([])}
          onSignOut={handleSignOut}
        />

        {refreshError && (
          <div className="stale-banner" role="status">
            <AlertTriangle size={15} />
            <span>
              <strong>Connection lost.</strong> Showing the last known cluster state. {refreshError}
            </span>
            <button type="button" className="btn btn--tiny btn--ghost" onClick={() => void refreshOverview()}>
              {refreshing ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}
              Retry
            </button>
          </div>
        )}

        <main className="page" key={view}>
          {view === 'overview' && (
            <OverviewPage
              overview={overview}
              groups={groups}
              runs={runs}
              onNavigate={navigate}
              onOpenWizard={() => openWizard([])}
              onMoveVmIds={(vmIds) => openWizard(vmIds, 'storage')}
              onOpenRun={handleOpenRun}
            />
          )}
          {view === 'vms' && (
            <VmsPage
              overview={overview}
              groups={groups}
              onGroupsChange={updateGroups}
              onMoveVmIds={(ids) => openWizard(ids, 'storage')}
              onMigrateVmIds={(ids) => openWizard(ids, 'host')}
              notify={notify}
            />
          )}
          {view === 'storage' && <StoragePage overview={overview} onOpenWizard={() => openWizard([])} />}
          {view === 'migrations' && (
            <MigrationsPage
              overview={overview}
              runs={runs}
              initialRunId={focusRunId}
              onOpenWizard={() => openWizard([])}
              onPlanAgain={handlePlanAgain}
              notify={notify}
            />
          )}
        </main>
      </div>

      <CustomizePanel
        open={customizeOpen}
        prefs={prefs}
        onChange={setPrefs}
        onReset={() => setPrefs({ ...DEFAULT_PREFS })}
        onClose={() => setCustomizeOpen(false)}
      />

      {wizardSeed && (
        <MigrationWizard
          key={wizardSeed.nonce}
          initialVmIds={wizardSeed.vmIds}
          initialKind={wizardSeed.kind}
          overview={overview}
          groups={groups}
          onClose={() => setWizardSeed(null)}
          onStarted={handleRunStarted}
        />
      )}

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
