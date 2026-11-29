// Fork guard: these fail if a rebase brings T3's telemetry back. See NO_TELEMETRY.md.
import { assert, it, vi } from "@effect/vitest";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

// Needing no HttpClient, filesystem, or config is the proof that it cannot send anything.
const analyticsNeedsNothing: Layer.Layer<AnalyticsService.AnalyticsService> =
  AnalyticsService.layerDisabled;

it.effect("product analytics record nothing", () =>
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    assert.isFalse(yield* analytics.record("client.turn.requested", { provider: "codex" }));
    assert.isFalse(yield* analytics.record("agent.feedback", {}, { anonymous: true }));
    yield* analytics.recordOwners([{ source: "connect", ownerId: "owner" }], "server");
    yield* analytics.flush;
  }).pipe(Effect.provide(analyticsNeedsNothing)),
);

it.effect("relay tracing exports no spans, even with tracing credentials configured", () =>
  Effect.gen(function* () {
    // Upstream reads these when the module loads, so they are set before importing it.
    vi.stubEnv("T3CODE_RELAY_CLIENT_OTLP_TRACES_URL", "https://traces.example.com/v1/traces");
    vi.stubEnv("T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET", "relay");
    vi.stubEnv("T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN", "token");
    vi.stubEnv("T3CODE_TELEMETRY_ENABLED", "true");
    vi.resetModules();
    const relay = yield* Effect.promise(() => import("../cloud/relayTracing.ts"));
    vi.unstubAllEnvs();

    for (const layer of [relay.layerServerRelayBroker, relay.layerHeadlessRelayClient]) {
      const tracer = yield* Effect.service(RelayTracing.RelayClientTracer).pipe(
        Effect.provide(
          layer.pipe(
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provide(FetchHttpClient.layer),
          ),
        ),
      );
      assert.isTrue(Option.isNone(tracer));
    }
  }),
);
