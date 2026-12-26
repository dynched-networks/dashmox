# README screenshots

These images come from the built-in demo cluster, Northstar, in the default
configuration: dark theme, comfortable density, 90% dashboard scale. They are
shown in the [project README](../../README.md#screenshots).

| File | Shows |
| --- | --- |
| `overview.png` | Cluster overview on a fresh demo server |
| `virtual-machines.png` | Workload groups and the cluster guest list |
| `storage-devices.png` | Storage devices with `ceph-hdd` expanded to show its guests |
| `storage-move-wizard.png` | Storage move wizard, Review step: the Production core group (5 VMs, 10 disks) to `ceph-nvme` |
| `host-migration-wizard.png` | Host migration wizard, Review step: 3 VMs to `pve-01`, 2 VMs already there |
| `migration-running.png` | The same demo run on the Migrations page while disks are moving |
| `migration-complete.png` | The finished run, 10 of 10 disks moved |
| `customize.png` | The Customize drawer (theme, accent color, density, scale, grid) |
| `overview-light.png` | Cluster overview in the light theme, with the finished run in the history |
| `mobile-overview.png` | Cluster overview on a 390 px wide phone screen |
| `mobile-storage.png` | Storage devices on a 390 px wide phone screen |
| `mobile-migrations.png` | The finished run on a 390 px wide phone screen |

## Refresh the screenshots

The capture script uses [Playwright](https://playwright.dev/) with Chromium. Playwright is not a Dashmox
dependency, so install it without saving it to `package.json`. The script
starts from the sign-in page and runs one demo storage move, so start with a
freshly restarted demo server.

```bash
npm run build
DASHMOX_ADMIN_PASSWORD=dashmox-demo PORT=3000 npm start   # terminal 1
npm install --no-save playwright && npx playwright install chromium
node docs/screenshots/capture.mjs                          # terminal 2
```

The script reads `DASHMOX_URL` (default `http://127.0.0.1:3000`) and
`DASHMOX_ADMIN_PASSWORD` (default `dashmox-demo`).

- Desktop images are 1440 px wide; phone images are 390 px wide.
- The heights in `HEIGHTS` in `capture.mjs` make each image end in a gap
  between cards, rows, or panels. After a UI change, check the bottom edge of
  each image and adjust `HEIGHTS` if needed.
- The script checks the state of each shot (the plan verdict, a running run
  with its Stop button and no toast, a finished run with 10 of 10 disks, the
  host migration review, and the light theme) and exits with an error if a
  page throws an error.
- Restart the demo server after the capture to reset the demo cluster and run
  history.
