# No-telemetry fork

This branch (`no-telemetry`) is upstream T3 Code with every path that sends usage or diagnostic
data to T3's services turned off in code, not by environment variables. Each change is marked
with a `// Fork:` comment.

## What is off

| Data                                 | Where it went         | Change                                                                                                         |
| ------------------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Product usage events, agent feedback | `ingest.t3.codes`     | `server.ts` wires `AnalyticsService.layerDisabled`, which records nothing and never writes the install-id file |
| Server relay connection traces       | Axiom, via T3 Connect | `cloud/relayTracing.ts` has no tracing config                                                                  |
| Client relay traces (web, desktop)   | Axiom, via T3 Connect | `ws.ts` always tells clients `relayTracingAllowed: false`. That includes app.t3.codes when it connects to you. |
| Mobile crash reports (own builds)    | T3 Connect relay      | `observe.ts` reports crash reporting as unavailable, which also hides its setting                              |

`apps/server/src/telemetry/noTelemetry.test.ts` fails if a rebase brings either server path back.

## What still talks to T3's services, and why

These are features, not telemetry. Each one only runs when you use it:

- **T3 Connect** (remote access) goes through `relay.t3.codes`. Don't sign in to Connect, and use
  your LAN or Tailscale instead, if no traffic may leave your network.
- **Publish agent activity** (Settings → Sharing & access) sends thread titles and turn status to
  the relay for mobile notifications. Leave it off.
- **app.t3.codes and the store mobile apps** are upstream builds this fork can't change. Turn off
  **Send crash reports** and **Send connection traces** in the mobile app's Settings → About T3 Code
  → Diagnostics. Use your own server's web UI rather than app.t3.codes.

Nothing in your own builds sends relay traces from web, desktop, or mobile: their tracing tokens
are injected only by upstream's release CI. Desktop builds made with `fork-build-win.ps1` update only
from your own checkout (see below), so upstream releases can't replace this fork.

## Keeping up with upstream

### From the app

An app built with `.\scripts\fork-build-win.ps1` updates itself from the checkout that built it.
The sidebar's update button (and its automatic checks) fetch upstream's tags and offer the newest
stable one. Its tooltip lists the upstream commits that touched telemetry code; read those first.
Clicking the update then:

1. Refuses if the checkout has uncommitted changes or another branch checked out.
2. Rebases the branch onto the new tag. A conflict aborts the rebase and leaves the branch as it was.
3. Runs `vp i` and the no-telemetry test, and stops if the test fails.
4. Builds with `fork-build-win.ps1`, then pushes with `git push --force-with-lease`. A failed push
   only shows a notification.
5. Offers a restart that installs the new build.

The full output goes to `release\fork-update.log`. It takes as long as a normal build, and quitting
the app cancels it.

### By hand

This branch sits on upstream's latest **stable** release tag (`vX.Y.Z`), not on `main`. Nightlies
are built from `main`, and `main` keeps the last stable version number, so a build from `main` is
nightly code that calls itself stable.

One-time setup:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git
```

Find the newest stable tag (tags with a suffix, like `-nightly.20261129.1`, are nightlies):

```sh
git fetch upstream --tags
git tag -l "v*" --sort=-v:refname | grep -v -- - | head -n 1
```

Move the fork commit from the tag it sits on now to the new one, here `v0.1.13` to `v0.1.14`:

```sh
git rebase --onto v0.1.14 v0.1.13 no-telemetry
git log --oneline v0.1.13..v0.1.14 -- apps/server/src/telemetry apps/server/src/cloud packages/shared/src/relayTracing.ts apps/mobile/src/features/observability
vp i
cd apps/server && vp test run src/telemetry/noTelemetry.test.ts
```

The `git log` line lists upstream commits between the two releases that touched telemetry code.
Read them for new ways data could leave the machine before you build. Then build and push with
`git push --force-with-lease origin no-telemetry`.

## Building the Windows app

```powershell
.\scripts\fork-build-win.ps1
```

This builds the installer in `release\` with its WSL runtime, so projects inside WSL work too. Its
version is the stable tag the branch sits on (upstream only reads a tag that points exactly at
`HEAD`), and it records this checkout, branch and distro so the app can update itself.
Upstream builds that runtime on a Linux CI runner; here `scripts/fork-build-wsl-runtime.sh` builds
it inside your WSL distro (`-Distro <name>`, default `Ubuntu`) from the commit you have checked out,
in a clone at `~/t3code-build`. The first run installs Node, pnpm, and Rust into your WSL home
without sudo. Install `patchelf` once yourself: `sudo apt-get install -y patchelf`.

`vp run dist:desktop:win` still builds an installer without WSL support.
