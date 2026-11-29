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
are injected only by upstream's release CI. Desktop builds made locally have no update feed, so
upstream releases can't replace this fork.

## Keeping up with upstream

One-time setup:

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git
```

Each update:

```sh
git fetch upstream
git switch main && git merge --ff-only upstream/main && git push origin main
git switch no-telemetry && git rebase main
git log --oneline ORIG_HEAD..HEAD -- apps/server/src/telemetry apps/server/src/cloud packages/shared/src/relayTracing.ts apps/mobile/src/features/observability
cd apps/server && vp test run src/telemetry/noTelemetry.test.ts
```

The `git log` line lists upstream commits that touched telemetry code. Read them for new ways data
could leave the machine before you build.
