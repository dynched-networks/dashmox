import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Keyboard, LoaderCircle, RefreshCw, Terminal as TerminalIcon, X } from 'lucide-react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type RFB from '@novnc/novnc';
import type { ConsoleTarget, ConsoleType } from '../../shared/console';
import { ApiRequestError, api } from '../api';
import { Modal } from './Modal';

export interface ConsoleRequest {
  target: ConsoleTarget;
  label: string;
}

interface ConsoleModalProps {
  request: ConsoleRequest | null;
  onClose: () => void;
}

type Phase = 'connecting' | 'ready' | 'error';

function consoleWsUrl(id: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/api/console/ws?id=${encodeURIComponent(id)}`;
}

// The terminal and noVNC code are large. Load them only when a console needs them.
async function loadTerminalRuntime(): Promise<{
  Terminal: typeof import('@xterm/xterm').Terminal;
  FitAddon: typeof import('@xterm/addon-fit').FitAddon;
}> {
  try {
    const [xterm, fitAddon] = await Promise.all([
      import('@xterm/xterm'),
      import('@xterm/addon-fit'),
      // The terminal styles load together with the terminal code.
      import('@xterm/xterm/css/xterm.css'),
    ]);
    return { Terminal: xterm.Terminal, FitAddon: fitAddon.FitAddon };
  } catch {
    throw new Error('Could not load the terminal code. Check the connection and try again.');
  }
}

async function loadVncClient(): Promise<typeof import('@novnc/novnc').default> {
  try {
    return (await import('@novnc/novnc')).default;
  } catch {
    throw new Error('Could not load the noVNC console code. Check the connection and try again.');
  }
}

function kindLabel(target: ConsoleTarget): string {
  if (target.kind === 'node') return 'Host terminal';
  if (target.kind === 'lxc') return `Container ${target.vmid} terminal`;
  return `VM ${target.vmid} graphical console`;
}

export function ConsoleModal({ request, onClose }: ConsoleModalProps) {
  return (
    <Modal
      open={Boolean(request)}
      onClose={onClose}
      className="console-modal"
      overlayClassName="overlay--console"
      label={request ? `${request.label} console` : 'Console'}
    >
      {request && (
        <ConsoleSessionView
          key={`${request.target.kind}-${request.target.node}-${request.target.vmid ?? 'host'}`}
          request={request}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function ConsoleSessionView({ request, onClose }: { request: ConsoleRequest; onClose: () => void }) {
  const consoleType: ConsoleType = request.target.kind === 'qemu' ? 'vnc' : 'term';
  const [phase, setPhase] = useState<Phase>('connecting');
  const [error, setError] = useState('');
  const [demo, setDemo] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const termHostRef = useRef<HTMLDivElement>(null);
  const vncHostRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);

  useEffect(() => {
    let cancelled = false;
    let term: Terminal | null = null;
    let fit: FitAddon | null = null;
    let socket: WebSocket | null = null;
    let rfb: RFB | null = null;
    let pingTimer: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let removeResize: (() => void) | null = null;
    let manualClose = false;

    setPhase('connecting');
    setError('');
    setDemo(false);
    rfbRef.current = null;

    const stop = (): void => {
      manualClose = true;
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      removeResize?.();
      removeResize = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (socket) {
        const current = socket;
        socket = null;
        current.onopen = null;
        current.onmessage = null;
        current.onerror = null;
        current.onclose = null;
        if (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING) current.close();
      }
      if (rfb) {
        const current = rfb;
        rfb = null;
        rfbRef.current = null;
        try {
          current.disconnect();
        } catch {
          // The socket may already be closed.
        }
      }
      if (term) {
        const current = term;
        term = null;
        current.dispose();
      }
      fit = null;
    };

    const startDemoShell = (terminal: Terminal): void => {
      const isHost = request.target.kind === 'node';
      const shellName = isHost ? request.target.node : request.label;
      const prompt = `root@${shellName}:~# `;
      const banner = isHost
        ? [
            `Debian GNU/Linux 13 ${request.target.node} tty1`,
            'Demo host shell. No commands run on a real machine.',
            '',
          ]
        : [
            `Container ${request.target.vmid} (${request.label})`,
            'Demo container shell. No commands run on a real machine.',
            '',
          ];
      terminal.write(banner.join('\r\n') + prompt);
      let line = '';

      const run = (command: string): void => {
        const trimmed = command.trim();
        let nextPrompt = true;
        if (!trimmed) {
          // Empty command: show a new prompt.
        } else if (trimmed === 'help') {
          terminal.write('Demo commands: help, hostname, ls, uptime, pveversion, whoami, clear, exit');
        } else if (trimmed === 'hostname') {
          terminal.write(shellName);
        } else if (trimmed === 'ls') {
          terminal.write(isHost ? 'backups  cluster  docs  storage' : 'bin  boot  dev  etc  home  root  tmp');
        } else if (trimmed === 'uptime') {
          terminal.write('up 14 days, 3:22, 1 user, load average: 0.34, 0.28, 0.22');
        } else if (trimmed === 'pveversion') {
          terminal.write('pve-manager/9.1.4/demo (running kernel: 6.14.8-1-pve)');
        } else if (trimmed === 'whoami') {
          terminal.write('root');
        } else if (trimmed === 'clear') {
          terminal.clear();
          nextPrompt = false;
          terminal.write(prompt);
        } else if (trimmed === 'exit') {
          terminal.write('This demo shell stays open. Close the console window to leave.');
        } else {
          terminal.write(`${isHost ? 'bash' : 'sh'}: ${trimmed}: command not found`);
        }
        if (nextPrompt) terminal.write(`\r\n${prompt}`);
      };

      const onData = terminal.onData((data) => {
        for (const ch of data) {
          if (ch === '\r' || ch === '\n') {
            terminal.write('\r\n');
            const command = line;
            line = '';
            run(command);
          } else if (ch === '\x7f' || ch === '\b') {
            if (line.length > 0) {
              line = line.slice(0, -1);
              terminal.write('\b \b');
            }
          } else if (ch === '\x03') {
            line = '';
            terminal.write('^C\r\n' + prompt);
          } else if (ch >= ' ') {
            line += ch;
            terminal.write(ch);
          }
        }
      });
      removeResize = () => onData.dispose();
    };

    void (async () => {
      try {
        const created = await api.createConsole(request.target);
        if (cancelled) return;
        setDemo(created.demo);

        if (created.console === 'term') {
          const host = termHostRef.current;
          if (!host) throw new Error('The console view is not ready. Close the window and try again.');
          const { Terminal, FitAddon } = await loadTerminalRuntime();
          if (cancelled) return;
          term = new Terminal({
            cursorBlink: true,
            fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            fontSize: 13,
            lineHeight: 1.25,
            scrollback: 5000,
            theme: {
              background: '#07090c',
              foreground: '#e7ebf0',
              cursor: '#ff6b35',
              cursorAccent: '#07090c',
              selectionBackground: 'rgba(255, 107, 53, 0.28)',
            },
          });
          fit = new FitAddon();
          term.loadAddon(fit);
          term.open(host);
          const terminal = term;

          const doFit = (): void => {
            try {
              fit?.fit();
            } catch {
              // The window may be hidden during close.
            }
          };

          resizeObserver = new ResizeObserver(() => {
            doFit();
          });
          resizeObserver.observe(host);

          if (created.demo) {
            startDemoShell(terminal);
            setPhase('ready');
            window.requestAnimationFrame(() => {
              if (cancelled) return;
              doFit();
              terminal.focus();
            });
            return;
          }

          const ws = new WebSocket(consoleWsUrl(created.id), 'binary');
          socket = ws;
          ws.binaryType = 'arraybuffer';
          const encoder = new TextEncoder();
          const send = (payload: string): void => {
            if (ws.readyState === WebSocket.OPEN) ws.send(payload);
          };

          ws.onopen = () => {
            if (cancelled) return;
            setPhase('ready');
            doFit();
            send(`1:${terminal.cols}:${terminal.rows}:`);
            window.requestAnimationFrame(() => {
              if (!cancelled) terminal.focus();
            });
          };
          ws.onmessage = (event) => {
            if (cancelled) return;
            const data = event.data;
            if (typeof data === 'string') terminal.write(data);
            else if (data instanceof ArrayBuffer) terminal.write(new Uint8Array(data));
            else if (data instanceof Blob) {
              void data.arrayBuffer().then((buffer) => {
                if (!cancelled) terminal.write(new Uint8Array(buffer));
              });
            }
          };
          ws.onerror = () => {
            // onclose reports the failure with the server's reason.
          };
          ws.onclose = (event) => {
            if (cancelled || manualClose) return;
            setError(event.reason?.trim() || 'The console connection closed.');
            setPhase('error');
          };

          terminal.onData((data) => {
            send(`0:${encoder.encode(data).length}:${data}`);
          });
          terminal.onResize(({ cols, rows }) => {
            send(`1:${cols}:${rows}:`);
          });
          pingTimer = window.setInterval(() => send('2'), 30_000);
          window.requestAnimationFrame(() => {
            if (!cancelled) doFit();
          });
          return;
        }

        if (created.demo) {
          setPhase('ready');
          return;
        }

        const host = vncHostRef.current;
        if (!host) throw new Error('The console view is not ready. Close the window and try again.');
        const RFBClient = await loadVncClient();
        if (cancelled) return;
        const client = new RFBClient(host, consoleWsUrl(created.id), {
          shared: true,
          wsProtocols: ['binary'],
          ...(created.password ? { credentials: { password: created.password } } : {}),
        });
        rfb = client;
        rfbRef.current = client;
        client.scaleViewport = true;
        client.resizeSession = false;
        client.clipViewport = false;
        client.focusOnClick = true;
        client.background = '#07090c';
        client.addEventListener('connect', () => {
          if (cancelled) return;
          setPhase('ready');
          client.focus();
        });
        client.addEventListener('disconnect', (event) => {
          if (cancelled || manualClose) return;
          const reason = typeof event.detail?.reason === 'string' ? event.detail.reason.trim() : '';
          setError(reason || 'The console connection closed.');
          setPhase('error');
        });
        client.addEventListener('securityfailure', (event) => {
          if (cancelled) return;
          const reason = typeof event.detail?.reason === 'string' ? event.detail.reason.trim() : '';
          setError(`VNC security check failed${reason ? `: ${reason}` : '.'}`);
          setPhase('error');
        });
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof ApiRequestError && caught.status === 401) return;
        setError(caught instanceof Error ? caught.message : 'Could not open the console.');
        setPhase('error');
      }
    })();

    return () => {
      cancelled = true;
      stop();
    };
  }, [request, attempt]);

  const retry = (): void => {
    setAttempt((value) => value + 1);
  };

  return (
    <div className="console-shell">
      <header className="console-modal__head">
        <span className="console-modal__icon">
          <TerminalIcon size={16} />
        </span>
        <div className="console-modal__title">
          <strong>{request.label}</strong>
          <span>
            {kindLabel(request.target)} · {request.target.node}
          </span>
        </div>
        <div className={`console-modal__status console-modal__status--${phase}`} role="status" aria-live="polite">
          {phase === 'connecting' ? <LoaderCircle size={12} className="spin" /> : <i />}
          <span>{phase === 'ready' ? (demo ? 'Demo' : 'Connected') : phase === 'connecting' ? 'Connecting' : 'Disconnected'}</span>
        </div>
        <div className="console-modal__actions">
          {consoleType === 'vnc' && !demo && (
            <button
              type="button"
              className="btn btn--tiny btn--ghost"
              onClick={() => rfbRef.current?.sendCtrlAltDel()}
              disabled={phase !== 'ready'}
              title="Send Ctrl+Alt+Del to the VM"
            >
              <Keyboard size={13} />
              Ctrl+Alt+Del
            </button>
          )}
          <button type="button" className="btn btn--tiny btn--ghost" onClick={retry} disabled={phase === 'connecting'}>
            <RefreshCw size={13} />
            Reconnect
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--sm console-modal__close"
            onClick={onClose}
            aria-label="Close console"
            title="Close console"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <div className="console-modal__body">
        {consoleType === 'term' ? (
          <div ref={termHostRef} className="console-term" aria-label={`${request.label} terminal`} />
        ) : (
          <div ref={vncHostRef} className="console-vnc" aria-label={`${request.label} graphical console`} />
        )}

        {consoleType === 'vnc' && demo && (
          <div className="console-demo-vnc" role="img" aria-label={`${request.label} demo desktop preview`}>
            <div className="console-demo-vnc__bar">
              <span />
              <span />
              <span />
              <strong>{request.label}</strong>
              <em>noVNC preview</em>
            </div>
            <div className="console-demo-vnc__desktop">
              <div className="console-demo-vnc__window">
                <header>
                  <strong>{request.label}</strong>
                  <span>demo guest</span>
                </header>
                <p>Graphical console preview</p>
                <small>In live mode, this window shows the VM screen over noVNC.</small>
                <div className="console-demo-vnc__lines">
                  <span>$ uname -sr</span>
                  <span>Linux 6.14.8-1-pve</span>
                  <span>$ _</span>
                </div>
              </div>
              <div className="console-demo-vnc__dock" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>
          </div>
        )}

        {phase === 'connecting' && (
          <div className="console-overlay-state" role="status">
            <LoaderCircle size={22} className="spin" />
            <span>Connecting to {request.label}…</span>
          </div>
        )}

        {phase === 'error' && (
          <div className="console-overlay-state console-overlay-state--error" role="alert">
            <AlertTriangle size={24} />
            <strong>Could not open the console.</strong>
            <p>{error}</p>
            <button type="button" className="btn btn--small btn--primary" onClick={retry}>
              <RefreshCw size={14} />
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
