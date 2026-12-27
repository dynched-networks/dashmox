# Dashmox

## ⚠️ Proof of concept: still under development, not ready for production

A customizable Proxmox VE dashboard with a focused migration feature: move every disk for one VM or a saved group of VMs to new storage, or migrate a group of VMs to another host, in one operation.

Dashmox is an initial proof of concept. It runs as a single Docker container and starts in a built-in demo mode, so you can try every screen before connecting a real cluster. A sign-in page protects the cockpit with one admin password.

## Screenshots

Every screenshot comes from the built-in demo cluster, Northstar, at the default 90% scale. The desktop screenshots use the dark theme unless noted.

![Cluster overview: quorum is holding, 3 nodes online, and workload group shortcuts](docs/screenshots/overview.png)

| Virtual machines | Storage devices |
| --- | --- |
| ![Virtual machines: workload groups and the cluster guest inventory](docs/screenshots/virtual-machines.png) | ![Storage devices with ceph-hdd expanded to show its guest list](docs/screenshots/storage-devices.png) |

| Storage move: Review step | Host migration: Review step |
| --- | --- |
| ![Storage move wizard on the Review step: 10 disks across 5 VMs to ceph-nvme](docs/screenshots/storage-move-wizard.png) | ![Host migration wizard on the Review step: 3 VMs move to pve-01 and 2 VMs are already there](docs/screenshots/host-migration-wizard.png) |

| Storage move in progress | Storage move finished |
| --- | --- |
| ![A demo storage move running on the Migrations page, partway through 10 disks](docs/screenshots/migration-running.png) | ![A finished demo storage move on the Migrations page, 10 of 10 disks complete](docs/screenshots/migration-complete.png) |

| Customize | Light theme |
| --- | --- |
| ![The Customize drawer with theme, accent color, density, scale, and grid settings](docs/screenshots/customize.png) | ![Cluster overview in the light theme](docs/screenshots/overview-light.png) |

| Phone: overview | Phone: storage | Phone: migrations |
| --- | --- | --- |
| ![Cluster overview on a 390 px wide phone screen](docs/screenshots/mobile-overview.png) | ![Storage devices on a 390 px wide phone screen](docs/screenshots/mobile-storage.png) | ![A finished storage move on a 390 px wide phone screen](docs/screenshots/mobile-migrations.png) |

The gallery lives in [docs/screenshots](docs/screenshots/README.md), with the steps to refresh it.

## What it does

- **Cluster overview** — quorum, nodes and their Proxmox versions, CPU, memory, storage totals, workload shortcuts, recent moves, and calm states for planned offline nodes. In live mode Dashmox caches each node's version for up to 5 minutes; an offline node keeps its last known version, and a node without a reported version shows `PVE unknown`.
- **Virtual machines** — search and filter the inventory, pick VMs one by one, and create saved workload groups such as "Production core". You can pick VMs by hand, or use filters such as "uses ceph-hdd" or "shared storage only" to narrow the list and tick the VMs to add. Select guests in the list to delete them and all their attached disks.
- **Storage** — one list of storage devices with capacity, usage, guest count, and node availability. Expand a device to see its content types and formats, its guest list (VMs, containers, and templates) with the disks or attached media on that device, and for node-local storage every node with its own used, free, total, percent, and state. Offline nodes show that their storage was not read. The page also has a **Snapshots** area that lists every guest snapshot in the cluster and deletes selected snapshots in bulk.
- **Storage moves** — a three-step wizard (Sources → Target → Review) that plans and runs all disk moves for a VM or group.
- **Host migrations** — move several VMs to another node from the same wizard. Dashmox checks shared storage, node state, target storage access, and target memory before it allows a run.
- **Web consoles** — open a terminal on an online host, a graphical noVNC screen for a running QEMU VM, or a terminal for a running LXC container, without opening Proxmox.

## Workload groups and filters

A workload group is a saved shortcut for migrations. A group always keeps an exact list of VM IDs that you pick; it does not change by itself when the cluster changes. The group editor has two ways to pick VMs:

- **Pick VMs** — search the list and tick the VMs to add. The group keeps the same VM IDs when the cluster changes.
- **Use filters** — narrow the list with filter rules, then tick the VMs to add from the filtered results. The filter only helps you choose VMs; the group keeps the VMs you tick, even when the filter changes or you clear it. You can run a storage move or host migration on the group at any time.

Filter rules (used only to narrow the list in the editor; every active rule must match):

- **Storage in use** — pick one or more storage devices and match VMs that use *any of*, *all of*, or *none of* them. "In use" counts every storage device that holds the VM's disks (including unused disks), ISO images, cloud-init disks, or other attached storage volumes. Physical host devices are not storage pools.
- **Storage sharing** — *Shared storage only* matches VMs whose storage devices are all marked shared (useful before a host migration). *Uses node-local storage* matches VMs with at least one node-local storage.
- **Node** — VMs on any selected node.
- **Power state** — running, stopped, or paused.
- **Tags** — VMs with at least one selected tag.
- **Pool** — VMs in any selected pool.

Containers and templates are never included in workload groups; migrations support QEMU virtual machines only. If Dashmox cannot read a VM configuration, that VM does not match storage rules and shows "storage not read" in the editor. In live mode Dashmox caches guest storage lists for up to 30 seconds to keep large clusters responsive; storage moves made in Dashmox refresh them at once, while changes made directly in Proxmox can take up to 30 seconds to show. Groups saved by older Dashmox versions with filter rules are converted once to fixed VM lists using the VMs that match at load time. If a VM's storage cannot be read at that moment and the old rules include storage, the VM joins the converted group when its other rules match, so no VM is lost. The demo "Data services" group contains VMs 106, 107, and 108.

## Node acknowledgements

If you keep some nodes powered off on purpose, you can acknowledge them so Dashmox does not show an alarm.

- Open **Node settings** in the sidebar or top bar. Switch on **Acknowledge** for each node you stop on purpose. You can do this while the node is online, before you shut it down.
- An acknowledgement applies only while the node is offline. The overview stays calm, shows how many nodes are offline as planned, and keeps the node name visible.
- When an acknowledged node comes back online, Dashmox removes its acknowledgement. If that node goes offline again later, it needs attention again. Dashmox reads node status when cluster data loads or refreshes (every 15 seconds while a browser is open). An acknowledgement you set while the node was online clears only after Dashmox has seen the node offline and then online. If no browser was open while the node was offline, the acknowledgement stays.
- When a node is offline and not yet acknowledged, choose **Acknowledge** on its row in **Cluster nodes** on the Overview page.
- Acknowledgements do not hide real problems. Lost quorum still shows a warning, and a node with unknown status still needs attention. Migration planning still treats acknowledged nodes as offline and never targets them.
- Acknowledgements belong to the current cluster name. If you point Dashmox at a different cluster, saved node names from the old cluster do not apply, even when the new cluster uses the same node names.
- Live mode saves acknowledgements to `DATA_DIR/settings.json` on the Dashmox server, so every browser sees them. If the file cannot be written, Dashmox keeps the old settings and shows an error. If another browser saved settings first, Dashmox asks you to check the latest state before you try again. The same file records which acknowledgements were used while their node was offline, so Dashmox still clears them when the node comes back online after a server restart. Demo mode keeps settings in memory until the server restarts. Saved names that are not in the current cluster stay listed in **Node settings** so you can remove them. A settings file from an older Dashmox version has no cluster name; Dashmox attaches that old list to the first cluster it reads after the upgrade. An old acknowledgement counts as used, so it clears when its node is online again.

## Web consoles

Dashmox can open a browser console for hosts and guests. The console runs through the Dashmox server, so the browser never needs direct access to Proxmox port 8006.

- **Host terminal** — on **Overview**, choose the terminal button on an online node row in **Cluster nodes**. This opens a root shell on that node.
- **QEMU VM console** — on **Virtual machines**, choose the terminal button on a running QEMU row. This opens the VM screen with noVNC, with a **Ctrl+Alt+Del** button.
- **LXC container console** — on **Virtual machines**, choose the terminal button on a running container row. This opens a shell inside the container.
- Console buttons are disabled for stopped guests and hidden for templates. Start the guest in Proxmox first.
- Console input goes directly to the host or guest. Anyone with the Dashmox admin password can use it. Use the same care as a Proxmox console.
- In live mode, the Proxmox token or user needs `Sys.Console` on `/nodes` for host terminals, and `VM.Console` on `/vms` for guest consoles. The console WebSocket also needs Proxmox `vncwebsocket` access; a reverse proxy in front of Dashmox must pass WebSocket upgrades for `/api/console/ws`. The TLS setting `PROXMOX_VERIFY_TLS` applies to console connections too.
- In demo mode, the console window shows a simulated shell or a preview screen. No real commands run.
- Console sessions are single-use and expire after 60 seconds. Each browser console needs a new session. Closing the window disconnects it.

## Quick start (demo)

Requires Node.js 22 or newer. Demo mode uses a simulated cluster named "Northstar" with no Proxmox connection.

```bash
npm install
npm run build
DASHMOX_ADMIN_PASSWORD='choose-a-strong-password' PORT=8080 npm start
```

Open http://localhost:8080 and sign in with the password you set.

For development with hot reload, set `DASHMOX_ADMIN_PASSWORD` and run `npm run dev`. The API listens on port 8787 and Vite serves the UI on http://localhost:3000 with an `/api` proxy.

## Run with Docker

Build the image and start the demo:

```bash
docker build -t dashmox:0.1.0 .
docker run --rm -p 34501:8080 -e DASHMOX_ADMIN_PASSWORD='choose-a-strong-password' -v dashmox-data:/data dashmox:0.1.0
```

Open http://localhost:34501 and sign in with the admin password. The app listens on port 8080 inside the container, and Docker publishes it on host port 34501. Live-mode run history and per-cluster node settings are stored in the `/data` volume; demo mode keeps runs and settings in memory.

Or use Docker Compose:

```bash
cp .env.example .env   # set DASHMOX_ADMIN_PASSWORD and, if needed, the host port and live mode
docker compose up --build -d
```

Set `DASHMOX_ADMIN_PASSWORD` in `.env` before the first start. `.env.example` leaves it empty. Compose stops with an error if the password is missing or empty.

Open http://localhost:34501. To change the Docker host port for Compose, set `DASHMOX_HOST_PORT` in `.env` and run `docker compose up -d` again. You do not need to edit `docker-compose.yml`. The app still listens on port 8080 inside the container. For `docker run`, change the left side of the `-p` value instead.

## Sign in

Dashmox shows a sign-in page before it loads the cockpit. Set the admin password with `DASHMOX_ADMIN_PASSWORD` (at least 8 characters). The server reads it at startup.

- A correct sign-in sets a signed, HttpOnly session cookie that lasts 12 hours. Use **Sign out** in the top bar to end the session.
- Each client address gets 8 wrong-password tries in a 5-minute window. After that, sign-in is paused until the window ends. The server uses the address it sees, so behind Docker or a reverse proxy all clients share one limit.
- Only `GET /api/health`, `POST /api/auth/login`, and `POST /api/auth/logout` answer without a session. Every other `/api` route returns `401` until you sign in.
- Sessions live in server memory. Restarting the server signs you out. Changing the password ends all sessions.
- Dashmox has no built-in HTTPS. Put it behind an HTTPS reverse proxy or VPN before you use it outside a trusted network. The session cookie gets the `Secure` flag when Dashmox sees an HTTPS request.

## Connect a live Proxmox cluster

Set these environment variables in `.env`. For `docker run`, pass the container variables with `-e`. `DASHMOX_HOST_PORT` is read only by Docker Compose from `.env`.

| Variable | Default | Notes |
| --- | --- | --- |
| `DASHMOX_ADMIN_PASSWORD` | required | Password for the Dashmox sign-in page. Use at least 8 characters; longer is better. Dashmox will not start without it. Changing it signs out all sessions. |
| `DEMO_MODE` | auto | `true` forces demo. `false` forces live. If unset, Dashmox uses live when `PROXMOX_HOST` is set, otherwise demo. |
| `PROXMOX_HOST` | — | Full URL such as `https://pve.example.com:8006`, or a bare host such as `pve.example.com`. A bare host without a port defaults to `https://<host>:8006`. |
| `PROXMOX_TOKEN_ID` | — | API token ID, for example `dashmox@pve!dashmox`. Recommended. |
| `PROXMOX_TOKEN_SECRET` | — | API token secret. |
| `PROXMOX_USER` | — | Alternative to a token: username such as `dashmox@pve`. Use a dedicated account without 2FA. |
| `PROXMOX_PASSWORD` | — | Password for `PROXMOX_USER`. |
| `PROXMOX_VERIFY_TLS` | `false` | Set to `true` if Proxmox has a trusted certificate. The default accepts the self-signed certificate created by Proxmox. |
| `PORT` | `8080` in Docker, `8787` locally | Port the app listens on inside the container or on the local machine. The Docker examples publish container port `8080` on host port `34501` by default. |
| `DATA_DIR` | `./data` locally, `/data` in Docker | Where live run history is stored. |
| `DASHMOX_HOST_PORT` | `34501` | Docker Compose only. Host port for the UI and API. Compose reads it from `.env` and maps it to container port `8080`. |

### Create a Proxmox API token and role

1. **Datacenter → Permissions → Roles** and add a role, for example `Dashmox`, with these privileges:
   - `Sys.Audit` — read cluster status and Proxmox versions (cluster and per node)
   - `VM.Audit` — read VM configuration, disks, and snapshots
   - `VM.Config.Disk` — move VM disks
   - `VM.Migrate` — migrate VMs between cluster nodes
   - `VM.Allocate` — delete guests and their attached disks (optional; required for guest delete)
   - `VM.Snapshot` — delete snapshots (optional; required for snapshot delete)
   - `Datastore.Audit` — read storage status
   - `Datastore.AllocateSpace` — write to the target storage
   - `Sys.Console` — open host terminals (optional; required for host consoles)
   - `VM.Console` — open VM and container consoles (optional; required for guest consoles)
2. **Datacenter → Permissions → Users** and add a user, for example `dashmox@pve`, or use an existing account.
3. **Datacenter → Permissions → API Tokens** and create a token for that user, for example `dashmox@pve!dashmox`. Save the secret; Proxmox shows it only once. Leave **Privilege Separation** unchecked so the token inherits the user's permissions, or grant the same role to the token path separately.
4. **Datacenter → Permissions → Add → User Permission**: choose the user, path `/`, and the `Dashmox` role. If you prefer tighter scope, grant the audit privileges at `/`, `VM.Config.Disk`, `VM.Migrate`, `VM.Allocate`, and `VM.Snapshot` on `/vms`, and `Datastore.AllocateSpace` on the target storage path.

Set `PROXMOX_TOKEN_ID` to the full token ID (`user@realm!token-name`) and `PROXMOX_TOKEN_SECRET` to the secret.

## How storage moves work

1. **Sources** — pick one VM, several VMs, or a saved group. Groups are fixed VM lists stored in the browser; they do not change Proxmox.
2. **Target** — choose a storage that accepts VM disks (`images`) and is enabled and active on every selected VM's node. Choose whether to delete source disks after each copy, pick a disk format (or Auto), optionally set a bandwidth cap in MiB/s, and set how many VMs to move at a time (1 to 8, default 1).
3. **Review** — Dashmox reads fresh cluster facts and shows every disk, what will move, what will be skipped, and any blockers or warnings.

When you press start, the server rebuilds the plan again from fresh facts. If anything is blocked, the run is rejected. Otherwise disks move for **up to the chosen number of VMs at a time**. Disks on the same VM still move one by one, because Proxmox locks a VM during a disk move. With the default of 1, disks move one at a time. After the first failed disk, no new moves start: moves already running finish, and waiting disks are marked skipped. You can stop a run while it is active — finished disks stay on the target.

For live storage moves, Dashmox reads the Proxmox task log while each disk copy runs. Proxmox progress lines such as `mirror-scsi0: transferred 785.0 MiB of 50.0 GiB (1.53%) in 7s` set the disk progress bar, the copied size, and the overall run progress bar. The bar stays indeterminate when Proxmox prints no progress lines in the task log, for example on older Proxmox versions with a different log format. Progress follows the copy of the disk; the final configuration update after the copy can take a short moment. Live host migrations show memory progress instead; see [How host migrations work](#how-host-migrations-work).

Safety checks in the planner:

- Target storage must exist, be enabled and active, and accept `images` on each VM's node.
- Shared storage is counted once; node-local storage is counted per node. Total copy size must fit in free space.
- LXC containers, templates, and missing VM IDs are blocked. Storage moves support QEMU virtual machines only.
- Snapshots are flagged. Proxmox refuses to delete a source disk when snapshots exist; with "Delete source" off, snapshots stay with the source and are not copied.
- Unused disks are included in the plan and flagged on their own row.
- Format support is advisory: if the target does not report the chosen format, Proxmox uses the storage's default format.

## How host migrations work

A host migration moves one VM, several VMs, or a saved group to another cluster node. With shared storage, Proxmox moves the VM configuration and live memory, not disk data.

1. **Sources** — pick one VM, several VMs, or a saved group. Use **Migrate host** on the Virtual machines page, or switch the wizard to **Host migration**.
2. **Target host** — choose an online node, set an optional bandwidth cap in MiB/s, and set how many VMs to migrate at a time (1 to 8, default 1). VMs already on the target node are skipped. Running VMs migrate online; stopped VMs migrate offline.
3. **Review** — Dashmox reads fresh cluster facts and shows each VM, its node route, every disk, and any blockers or warnings.

Host migration checks:

- The target node must exist and be online. Source nodes must be online too.
- Every disk, including unused disks, must be on **shared** storage. A VM with a disk on node-local storage is blocked. Move those disks to shared storage first.
- Attached CD-ROM, ISO, cloud-init, and other volumes must also be on shared storage. A local ISO image or cloud-init disk blocks the plan. Physical drives and host devices attached to a VM block the plan.
- The shared storage must be enabled and active, and provide the needed content (`images` for disks and cloud-init, `iso` for ISO images), on both the source and target nodes.
- Locked VMs are blocked until the Proxmox lock clears. LXC containers, templates, and missing VM IDs are blocked too. Host migrations support QEMU virtual machines only.
- VMs already on the target node are skipped. If every selected VM is already there, the plan is blocked.
- If the configured memory of the running VMs in the plan is larger than the free memory on the target node, Dashmox shows a warning. Proxmox can reject a live migration when memory runs out.
- Live migration also needs compatible network bridges on both nodes. Proxmox checks this when the migration starts.

When you press start, the server rebuilds the plan again from fresh facts and rejects the run if anything is blocked. VMs migrate **up to the chosen number of VMs at a time** (1 to 8, default 1). After the first failure, no new migrations start: migrations already running finish, and waiting VMs are marked skipped. You can stop an active run; active Proxmox tasks are cancelled. Finished VMs stay on the target node. Proxmox task log lines show up when a task fails or ends with warnings.

For live host migrations (running or paused VMs), Dashmox reads the Proxmox task log while the VM memory copy runs. Proxmox progress lines such as `migration active, transferred 1.2 GiB of 16.0 GiB VM-state, 505.3 MiB/s` set the VM progress bar, the overall run progress bar, and the job message, for example `Copying VM memory: 1.2 GiB of 16.0 GiB (8%, 505.3 MiB/s)`. The percent compares copied memory with the VM memory size. QEMU can send more than the memory size when the guest keeps changing memory, so the message shows `>100%` while the bar stays full. When Proxmox finishes the memory copy, the message changes to `Finishing live migration on <node>…` while the VM switches to the target node; the bar reaches 100 percent when the migration task succeeds. The bar stays indeterminate for offline migrations and when Proxmox prints no progress lines in the task log, for example on older Proxmox versions with a different log format.

## Delete guests

You can delete one guest or several guests at once from **Virtual machines**.

1. Tick the checkboxes for the VMs, containers, or templates to delete. The header checkbox selects every visible QEMU VM that is not a template, so a move stays available for them. Tick a container or a template on its own row to delete it.
2. Choose **Delete** in the selection bar. A warning dialog lists each selected guest, its node, and its disk size, and states that all attached disks are deleted.
3. Choose **Delete** in the dialog to confirm. Dashmox deletes a guest only after you confirm this warning.

What the delete does:

- Dashmox sends the Proxmox delete request with `purge=1`. Proxmox removes the guest configuration and every disk in it, including `unused` disks, from storage. Attached CD-ROM ISO images are not deleted. `purge=1` also removes the guest ID from backup, replication, and HA job settings in Proxmox.
- Dashmox does not set `destroy-unreferenced-disks`. Volumes with the guest ID that are not in the guest configuration stay on storage.
- The guest must be stopped. Running, paused, unknown, or locked guests, guests on a node that is not online, guests in an active Dashmox migration, and guest IDs that are not in the cluster block the whole request. Dashmox shows the reasons in the dialog or after a `409` response, and deletes nothing.
- If Proxmox refuses a delete in its task (for example, a guest with the Proxmox protection flag or a template with linked clones), Dashmox reports the error for that guest and continues with the other guests.
- Dashmox sends the delete requests one at a time. If Proxmox finishes a delete with warnings, Dashmox reports the guest as deleted with a warning. If a delete task fails, the other guests are still deleted and the failed guest stays listed in the dialog.
- Bulk delete includes LXC containers and templates. Moves in the selection bar still support QEMU VMs only. The server reads fresh cluster facts before it starts. In demo mode, the demo cluster and storage usage change until the server restarts.
- In live mode the Proxmox token or user needs `VM.Allocate` on `/vms/{vmid}`. Proxmox requires that privilege for delete requests, even when the guest is stopped. Dashmox waits up to 2 minutes for each Proxmox delete task.

## Delete snapshots

The **Storage** page has a **Snapshots** area. It lists every snapshot in the cluster, newest first, with the snapshot name, description, guest, node, date, and what it contains (RAM state or disk only).

1. Tick the checkboxes for the snapshots to delete, or use the header checkbox to select all visible snapshots. The search box filters by snapshot name, description, guest, node, or ID.
2. Choose **Delete** in the selection bar. A warning dialog lists each selected snapshot and states that a deleted snapshot cannot be restored or rolled back to.
3. Choose **Delete** in the dialog to confirm. Dashmox deletes snapshots only after you confirm this warning.

What the snapshot delete does:

- Dashmox sends `DELETE /nodes/{node}/qemu|lxc/{vmid}/snapshot/{name}` to Proxmox, one snapshot at a time. Proxmox merges the snapshot disks and keeps the current state of the guest. A running or stopped guest can have snapshots deleted. Dashmox does not delete the guest or its disks.
- Dashmox does not set `force`. If Proxmox cannot remove snapshot data from storage, the task fails and Dashmox reports the error for that snapshot.
- Locked guests, guests on a node that is not online, guests in an active Dashmox migration, and snapshots that no longer exist block the whole request. Dashmox shows the reasons in the dialog or after a `409` response, and deletes nothing.
- The list skips guests on offline nodes and guests whose snapshot list Proxmox cannot read. The Snapshots area shows a notice with those guests. Templates cannot have snapshots and are not listed.
- `current` in the Proxmox snapshot list is the running state, not a snapshot. Dashmox does not list it and rejects it in delete requests.
- Dashmox waits up to 15 minutes for each Proxmox snapshot delete task, because a snapshot merge can take a long time on large disks. If Proxmox finishes a delete with warnings, Dashmox reports the snapshot as deleted with a warning. If a delete task fails, the other snapshots are still deleted and the failed snapshots stay selected in the dialog.
- A bulk delete runs in one request and deletes snapshots one at a time. It has no cancel button. If a snapshot is still deleting after 15 minutes, Dashmox reports the task as not finished; refresh the list to see if the snapshot is gone. If a reverse proxy closes the request early, refresh the list to see what was removed.
- In live mode the Proxmox token or user needs `VM.Snapshot` on `/vms/{vmid}`. In demo mode, deletes change the demo cluster until the server restarts.
- The snapshot list only includes guests that the Proxmox token can see. If the token lacks `VM.Audit` on some guests, those guests are not listed and do not appear in the skipped notice. Grant `VM.Audit` on `/vms` to list every guest.
- A bulk delete request can remove up to 200 snapshots.

## Important limitations

- **Storage moves stay on one node.** Proxmox's `move_disk` API moves a disk to a storage available on the VM's current node. To move a VM to another node, use a host migration.
- **Guest deletes do not stop guests.** Dashmox deletes only stopped guests. It does not force-stop a running or paused guest, and it does not delete volumes that are not in the guest configuration.
- **Host migrations need shared storage.** Dashmox blocks host migrations if a selected VM has a disk or attached volume (ISO, cloud-init) on node-local storage, uses a physical host device, is locked, if shared storage is unavailable or unhealthy on a source or target node, or if a source or target node is offline. Dashmox does not copy node-local disks. Use Proxmox directly if you need a migration with local disks.
- **Proof of concept security.** Dashmox has one shared admin password and no built-in HTTPS or per-user accounts. Anyone with the password can view cluster state, open host and guest consoles, start storage moves or host migrations, and delete guests, their disks, and snapshots in live mode. Put it behind a trusted network, VPN, or HTTPS reverse proxy. Do not expose it to the internet.
- **Demo resets.** Demo runs and node acknowledgements live in memory, and the demo cluster resets when the server restarts. Live runs are saved to `DATA_DIR/dashmox.json`; runs interrupted by a restart are marked failed so they do not stay "running" forever. Live node acknowledgements are saved to `DATA_DIR/settings.json` under the cluster name.
- **Cluster scope uses the cluster name.** Node acknowledgements match the cluster name that Proxmox reports. Two different clusters with the same cluster name are not told apart. When Proxmox does not report a cluster name, Dashmox uses "Proxmox cluster" for all such connections.
- **Browser-local appearance and groups.** Theme, accent color, density, scale, grid, and VM groups are stored in `localStorage` per browser and per mode. A group keeps the VM IDs you picked in that browser. Node acknowledgements are not browser-local; they are saved on the Dashmox server.
- **Dashboard scale is visual zoom.** The Scale setting in Customize shrinks text, panels, and modals (default 90%). Responsive layout breakpoints still follow the browser window width, not the scaled width, so a few window sizes can wrap differently than with browser zoom. Browsers without CSS zoom stay at 100%.
- **Single process, no queue.** One server process runs migrations, with up to 8 VMs at a time in each run. There is no locking across multiple container replicas. Two runs that include the same VM can conflict in Proxmox.
- **Test live mode carefully.** Validate permissions and behavior on a non-production cluster or test VMs before using it on production workloads.

## API

All API routes except `GET /api/health`, `POST /api/auth/login`, and `POST /api/auth/logout` need a valid session cookie.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health check with current mode. Public. |
| `POST` | `/api/auth/login` | Sign in with `{ "password": "..." }`. Sets the session cookie. |
| `POST` | `/api/auth/logout` | End the current session and clear the cookie. |
| `GET` | `/api/overview` | Cluster, node, VM, and storage summary. |
| `GET` | `/api/settings?cluster=Northstar` | Acknowledged offline nodes for one cluster, with its revision. |
| `PUT` | `/api/settings` | Replace one cluster's list with `{ "cluster": "Northstar", "acknowledgedOfflineNodes": ["pve-03"] }`. |
| `POST` | `/api/vms/delete` | Re-read fresh guest facts, then delete stopped guests and their attached disks with `{ "vmIds": [105, 111] }`. Returns `409` with `blockers` if any guest is blocked. |
| `GET` | `/api/snapshots` | List every guest snapshot in the cluster, newest first. Includes `skipped` guests whose snapshot list Dashmox could not read. |
| `POST` | `/api/snapshots/delete` | Re-read fresh snapshot facts, then delete snapshots with `{ "snapshots": [{ "vmid": 102, "name": "pre-upgrade" }] }`. Returns `409` with `blockers` if any snapshot is blocked. |
| `POST` | `/api/console` | Create a short-lived console session for `{ "kind": "node", "node": "pve-01" }`, `{ "kind": "qemu", "node": "pve-01", "vmid": 101 }`, or `{ "kind": "lxc", "node": "pve-03", "vmid": 120 }`. |
| `GET` (WebSocket) | `/api/console/ws?id=...` | Relay terminal or VNC data for a console session. Needs the session cookie and a same-site origin. |
| `POST` | `/api/migrations/plan` | Build a side-effect-free storage move plan from fresh facts. |
| `GET` | `/api/migrations` | List runs (storage moves and host migrations). |
| `POST` | `/api/migrations` | Re-plan, then start a storage move. Returns `409` with the plan if blocked. |
| `POST` | `/api/host-migrations/plan` | Build a side-effect-free host migration plan from fresh facts. |
| `POST` | `/api/host-migrations` | Re-plan, then start a host migration. Returns `409` with `hostPlan` if blocked. |
| `GET` | `/api/migrations/:id` | One run with its job list and progress. |
| `POST` | `/api/migrations/:id/cancel` | Stop an active run. |

Example storage move plan request:

```json
{
  "vmIds": [101, 102, 103],
  "targetStorage": "ceph-nvme",
  "format": "auto",
  "deleteSource": true,
  "bwlimitMiB": null,
  "concurrency": 2
}
```

`concurrency` is optional in both plan and start requests. It sets how many VMs move at the same time: a whole number from 1 to 8, default 1.

Example host migration plan request:

```json
{
  "vmIds": [102, 105, 107],
  "targetNode": "pve-02",
  "bwlimitMiB": 200,
  "concurrency": 2
}
```

## Project structure

```
server/           Express API, Proxmox client, planner, runner, demo engine
shared/           Types and shared rules used by the API and UI
src/              React UI, pages, components, browser-local state
src/styles/       Hand-written CSS (themes, layout, responsive rules)
docs/screenshots/ README screenshots, notes, and the capture script
Dockerfile        Multi-stage build for the single container
docker-compose.yml
```

Theme options include Night ops (dark) and Daylight (light), four signal accents plus a custom color, comfortable or compact density, a dashboard scale from 80% to 100% (default 90%) that shrinks the whole dashboard like zooming out in the browser, and a blueprint grid toggle. Open **Customize** in the sidebar or the top bar to change them.

## Trademarks

Dashmox is an independent proof of concept by Dynched Networks. It is not affiliated with or endorsed by Proxmox Server Solutions GmbH. Proxmox is a registered trademark of Proxmox Server Solutions GmbH. The site mark shows the Dynched Networks node glyph over a faint Proxmox X in the Proxmox orange and light colors to identify the platform.
