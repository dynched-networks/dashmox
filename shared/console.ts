export type ConsoleKind = 'node' | 'qemu' | 'lxc';
export type ConsoleType = 'term' | 'vnc';

export interface ConsoleTarget {
  kind: ConsoleKind;
  node: string;
  vmid?: number;
}

export interface ConsoleSession {
  /** One-time session ID used to open the WebSocket. Empty in demo mode. */
  id: string;
  /** Terminal (xterm) for hosts and containers, graphical VNC for QEMU VMs. */
  console: ConsoleType;
  demo: boolean;
  /** VNC password from Proxmox. Only set for graphical QEMU consoles. */
  password?: string;
}

const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function validateConsoleTargetInput(
  input: unknown,
): { target: ConsoleTarget } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Add a console target.' };
  }
  const data = input as Record<string, unknown>;
  const kind = data.kind;
  if (kind !== 'node' && kind !== 'qemu' && kind !== 'lxc') {
    return { error: 'Console kind must be node, qemu, or lxc.' };
  }
  const node = typeof data.node === 'string' ? data.node.trim() : '';
  if (!node) return { error: 'Add the node name for the console.' };
  if (!NODE_NAME.test(node)) return { error: 'The node name is not valid.' };

  if (kind === 'node') {
    return { target: { kind, node } };
  }

  const vmid = data.vmid;
  if (typeof vmid !== 'number' || !Number.isInteger(vmid) || vmid < 100 || vmid > 999_999_999) {
    return { error: 'Add a valid VM ID for the console.' };
  }
  return { target: { kind, node, vmid } };
}
