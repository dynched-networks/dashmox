import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, Search, Trash2, X } from 'lucide-react';
import type { VmInfo } from '../../shared/types';
import { GROUP_COLORS, type VmGroup } from '../lib/groups';
import { Modal } from './Modal';
import { StatusPill } from './Status';

export interface GroupDraft {
  name: string;
  description: string;
  color: string;
  vmIds: number[];
}

interface GroupEditorProps {
  open: boolean;
  group: VmGroup | null;
  vms: VmInfo[];
  onClose: () => void;
  onSave: (draft: GroupDraft) => void;
  onRequestDelete: (group: VmGroup) => void;
}

export function GroupEditor({ open, group, vms, onClose, onSave, onRequestDelete }: GroupEditorProps) {
  const selectable = useMemo(
    () => vms.filter((vm) => vm.type === 'qemu' && !vm.template).sort((a, b) => a.vmid - b.vmid),
    [vms],
  );
  const selectableRef = useRef(selectable);
  selectableRef.current = selectable;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState<string>(GROUP_COLORS[0]!);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Reset the form only when the editor opens or switches to another group.
  // Overview polling replaces the vms array, which must not wipe edits in progress.
  useEffect(() => {
    if (!open) return;
    const allowed = new Set(selectableRef.current.map((vm) => vm.vmid));
    setName(group?.name ?? '');
    setDescription(group?.description ?? '');
    setColor(group?.color ?? GROUP_COLORS[0]!);
    setSelected(new Set((group?.vmIds ?? []).filter((id) => allowed.has(id))));
    setSearch('');
    setFormError(null);
  }, [open, group?.id]);

  const visible = selectable.filter((vm) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return (
      vm.name.toLowerCase().includes(query) ||
      String(vm.vmid).includes(query) ||
      vm.node.toLowerCase().includes(query) ||
      vm.tags.some((tag) => tag.toLowerCase().includes(query))
    );
  });
  const allVisibleSelected = visible.length > 0 && visible.every((vm) => selected.has(vm.vmid));

  const toggleVm = (vmid: number): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(vmid)) next.delete(vmid);
      else next.add(vmid);
      return next;
    });
    setFormError(null);
  };

  const toggleAllVisible = (): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const vm of visible) {
        if (allVisibleSelected) next.delete(vm.vmid);
        else next.add(vm.vmid);
      }
      return next;
    });
    setFormError(null);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Give the group a name.');
      return;
    }
    const ids = selectable.filter((vm) => selected.has(vm.vmid)).map((vm) => vm.vmid);
    if (ids.length === 0) {
      setFormError('Pick at least one VM for this group.');
      return;
    }
    onSave({ name: trimmed, description: description.trim(), color, vmIds: ids });
  };

  return (
    <Modal open={open} onClose={onClose} className="group-editor" label={group ? 'Edit workload group' : 'New workload group'}>
      <header className="panel-head">
        <div>
          <span className="eyebrow">Workload group</span>
          <h2>{group ? 'Edit group' : 'Group VMs by workload'}</h2>
          <p>Groups are shortcuts for plans. They do not change anything in Proxmox.</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close group editor">
          <X size={18} />
        </button>
      </header>

      <form onSubmit={submit}>
        <div className="group-editor__body">
          <div className="form-row">
            <div className="field">
              <label htmlFor="group-name">Name</label>
              <input
                id="group-name"
                className="input"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. Production core"
                maxLength={48}
                autoFocus
              />
            </div>
            <div className="field field--color">
              <label>Color</label>
              <div className="color-picker" role="group" aria-label="Group color">
                {GROUP_COLORS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`color-dot ${color === option ? 'is-active' : ''}`}
                    style={{ background: option }}
                    onClick={() => setColor(option)}
                    aria-label={`Use group color ${option}`}
                    aria-pressed={color === option}
                  >
                    {color === option && <Check size={13} />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="field">
            <label htmlFor="group-desc">
              Description <span className="optional">optional</span>
            </label>
            <input
              id="group-desc"
              className="input"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What belongs in this group?"
              maxLength={140}
            />
          </div>

          <div className="field">
            <div className="group-editor__vms-head">
              <label>
                VMs in this group <span className="count-badge">{selected.size} selected</span>
              </label>
              <button type="button" className="text-link" onClick={toggleAllVisible}>
                {allVisibleSelected ? 'Clear visible' : 'Select all visible'}
              </button>
            </div>
            <div className="search-box search-box--sm">
              <Search size={15} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Filter by name, ID, node, or tag"
                aria-label="Filter VMs"
              />
            </div>
            <div className="vm-checklist">
              {visible.length === 0 ? (
                <div className="mini-empty">No VMs match this filter.</div>
              ) : (
                visible.map((vm) => {
                  const checked = selected.has(vm.vmid);
                  return (
                    <label key={vm.vmid} className={`check-row ${checked ? 'is-checked' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleVm(vm.vmid)} />
                      <span className="check-box">
                        <Check size={13} />
                      </span>
                      <span className="vm-cell__name">
                        <strong>{vm.name}</strong>
                        <span>#{vm.vmid}</span>
                      </span>
                      <span className="node-chip">{vm.node}</span>
                      <StatusPill status={vm.status} />
                    </label>
                  );
                })
              )}
            </div>
            <p className="field-hint">Containers and templates are hidden: storage moves only support QEMU virtual machines.</p>
          </div>

          {formError && (
            <div className="form-error" role="alert">
              <AlertTriangle size={15} />
              {formError}
            </div>
          )}
        </div>

        <footer className="panel-foot panel-foot--split">
          <div>
            {group && (
              <button
                type="button"
                className="btn btn--ghost btn--small btn--danger-ghost"
                onClick={() => onRequestDelete(group)}
              >
                <Trash2 size={14} />
                Delete group
              </button>
            )}
          </div>
          <div className="panel-foot__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary">
              {group ? 'Save changes' : 'Create group'}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
