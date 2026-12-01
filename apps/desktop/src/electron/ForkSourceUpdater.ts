// @effect-diagnostics nodeBuiltinImport:off -- Runs git, vp, the fork build script and the installer as child processes.
// Fork: updates this fork from the checkout that built it, in place of electron-updater. A check
// fetches upstream's stable tags; a "download" rebases onto the newest one, builds, and pushes;
// install runs the built NSIS installer the way electron-updater would.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import {
  buildProgressOfLine,
  type ForkUpdateSource,
  forkReleaseNote,
  newestStableTag,
  parseForkUpdateSource,
  TELEMETRY_PATHS,
} from "../updates/forkSource.ts";
import * as ElectronUpdater from "./ElectronUpdater.ts";

const CHANNEL = "stable";
const UPSTREAM_REMOTE = "upstream";
const PUSH_REMOTE = "origin";
const MAX_CAPTURED_OUTPUT = 1024 * 1024;

class ForkUpdateError extends Schema.TaggedError<ForkUpdateError>()("ForkUpdateError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

const killTree = (child: NodeChildProcess.ChildProcess) => {
  if (child.exitCode !== null || child.pid === undefined) return;
  // Only fork-build-win.ps1 enables this updater, so it runs on Windows. The build fans out to
  // node, wsl.exe and electron-builder, and only taskkill /T reaches them.
  NodeChildProcess.spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
    windowsHide: true,
    stdio: "ignore",
  });
};

interface RunOptions {
  readonly cwd: string;
  readonly log?: NodeFS.WriteStream;
  readonly onLine?: (line: string) => void;
}

/** Resolves with stdout; stdout and stderr both go to the log. */
const run = (command: string, args: ReadonlyArray<string>, options: RunOptions) =>
  Effect.callback<string, ForkUpdateError>((resume) => {
    options.log?.write(`\n> ${command} ${args.join(" ")}\n`);
    const child = NodeChildProcess.spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let partialLine = "";
    const onOutput = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      options.log?.write(text);
      if (!options.onLine) return;
      const lines = (partialLine + text).split(/\r?\n/);
      partialLine = lines.pop() ?? "";
      for (const line of lines) options.onLine(line);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString("utf8")).slice(-MAX_CAPTURED_OUTPUT);
      onOutput(chunk);
    });
    child.stderr.on("data", onOutput);
    child.once("error", (cause) => {
      resume(
        Effect.fail(
          new ForkUpdateError({ detail: `Could not start ${command}: ${cause.message}` }),
        ),
      );
    });
    child.once("close", (code) => {
      resume(
        code === 0
          ? Effect.succeed(stdout)
          : Effect.fail(
              new ForkUpdateError({
                detail: `${command} ${args[0] ?? ""} exited with code ${code}.`,
              }),
            ),
      );
    });
    return Effect.sync(() => killTree(child));
  });

const notifyPushFailed = (branch: string, logPath: string) => {
  if (!Electron.Notification.isSupported()) return;
  new Electron.Notification({
    title: "Update built, but not pushed",
    body: `Pushing ${branch} to ${PUSH_REMOTE} failed. The update still installs; push it yourself later. Log: ${logPath}`,
  }).show();
};

const make = (source: ForkUpdateSource, appVersion: string) => {
  const events = new NodeEvents.EventEmitter();
  let offeredTag: string | undefined;
  let installerPath: string | undefined;
  let allowDowngrade = false;

  const git = (args: ReadonlyArray<string>, log?: NodeFS.WriteStream) =>
    run("git", args, { cwd: source.repo, ...(log ? { log } : {}) });

  const checkForUpdates = Effect.gen(function* () {
    events.emit("checking-for-update");
    yield* git(["fetch", "--quiet", "--tags", UPSTREAM_REMOTE]);
    const newest = newestStableTag((yield* git(["tag", "--list", "v*"])).split("\n"));
    if (newest === undefined || compareSemverVersions(newest.slice(1), appVersion) <= 0) {
      offeredTag = undefined;
      events.emit("update-not-available");
      return;
    }
    const fromTag = `v${appVersion}`;
    const telemetryCommits = yield* git([
      "log",
      "--format=%h %s",
      `${fromTag}..${newest}`,
      "--",
      ...TELEMETRY_PATHS,
    ]).pipe(
      Effect.map((output) => output.split("\n")),
      Effect.orElseSucceed(() => undefined),
    );
    const releaseDate = (yield* git(["log", "-1", "--format=%cI", newest]).pipe(
      Effect.orElseSucceed(() => ""),
    )).trim();
    offeredTag = newest;
    events.emit("update-available", {
      version: newest.slice(1),
      releaseNotes: forkReleaseNote(telemetryCommits, fromTag),
      ...(releaseDate ? { releaseDate } : {}),
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({ channel: CHANNEL, cause }),
    ),
  );

  const buildUpdate = Effect.fn("ForkSourceUpdater.buildUpdate")(function* (
    tag: string,
    log: NodeFS.WriteStream,
    logPath: string,
  ) {
    const fail = (message: string) =>
      Effect.fail(new ForkUpdateError({ detail: `${message} Log: ${logPath}` }));
    const progress = (percent: number) => events.emit("download-progress", { percent });
    const version = tag.slice(1);
    progress(1);

    const branch = (yield* git(["symbolic-ref", "--quiet", "--short", "HEAD"], log).pipe(
      Effect.orElseSucceed(() => ""),
    )).trim();
    if (branch !== source.branch) {
      return yield* fail(`Check out ${source.branch} in ${source.repo}, then update again.`);
    }
    const changes = yield* git(["status", "--porcelain", "--untracked-files=no"], log);
    if (changes.trim() !== "") {
      return yield* fail(
        `${source.repo} has uncommitted changes. Commit or stash them, then update again.`,
      );
    }

    // The fork's commits sit on one stable tag; describe names it even after a failed build.
    const base = (yield* git(
      ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", "--exclude", "*-*", "HEAD"],
      log,
    )).trim();
    if (base !== tag) {
      yield* git(["rebase", "--onto", tag, base], log).pipe(
        Effect.catch(() =>
          git(["rebase", "--abort"], log).pipe(
            Effect.ignore,
            Effect.andThen(
              fail(
                `Rebasing ${source.branch} onto ${tag} hit conflicts, so the branch was left as it was. Run "git rebase --onto ${tag} ${base}" by hand.`,
              ),
            ),
          ),
        ),
      );
    }
    progress(5);

    yield* run("vp", ["i"], { cwd: source.repo, log }).pipe(
      Effect.catch(() => fail("vp i failed after the rebase.")),
    );
    progress(10);

    yield* run("vp", ["test", "run", "src/telemetry/noTelemetry.test.ts"], {
      cwd: NodePath.join(source.repo, "apps", "server"),
      log,
    }).pipe(
      Effect.catch(() =>
        fail(
          `The no-telemetry test fails on ${tag}, so nothing was built. Upstream changed telemetry code; check it before building.`,
        ),
      ),
    );
    progress(15);

    yield* run(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        NodePath.join(source.repo, "scripts", "fork-build-win.ps1"),
        "-Distro",
        source.distro,
      ],
      {
        cwd: source.repo,
        log,
        onLine: (line) => {
          const percent = buildProgressOfLine(line);
          if (percent !== undefined) progress(percent);
        },
      },
    ).pipe(Effect.catch(() => fail(`Building ${tag} failed.`)));

    const releaseDir = NodePath.join(source.repo, "release");
    const installer = NodeFS.readdirSync(releaseDir).find(
      (file) => file.startsWith(`T3-Code-${version}-`) && file.endsWith(".exe"),
    );
    if (installer === undefined) {
      return yield* fail(`The build left no T3-Code-${version} installer in ${releaseDir}.`);
    }
    progress(95);

    yield* git(["push", "--force-with-lease", PUSH_REMOTE, source.branch], log).pipe(
      Effect.catch(() => Effect.sync(() => notifyPushFailed(source.branch, logPath))),
    );

    installerPath = NodePath.join(releaseDir, installer);
    events.emit("update-downloaded", { version, downloadedFile: installerPath });
  });

  const downloadUpdate = Effect.suspend(() => {
    const tag = offeredTag;
    if (tag === undefined) {
      return Effect.fail(
        new ForkUpdateError({ detail: "There is no update to build. Check for updates first." }),
      );
    }
    const logPath = NodePath.join(source.repo, "release", "fork-update.log");
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
        return NodeFS.createWriteStream(logPath);
      }),
      (log) => buildUpdate(tag, log, logPath),
      (log) => Effect.sync(() => log.end()),
    );
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({ channel: CHANNEL, cause }),
    ),
  );

  // Feed, channel and download tuning mean nothing to a git source.
  const ignoreSetting = Effect.fn("ForkSourceUpdater.ignoreSetting")(function (_value: unknown) {
    return Effect.void;
  });

  return ElectronUpdater.ElectronUpdater.of({
    setFeedURL: ignoreSetting,
    setAutoDownload: ignoreSetting,
    setAutoInstallOnAppQuit: ignoreSetting,
    setChannel: ignoreSetting,
    setAllowPrerelease: ignoreSetting,
    allowDowngrade: Effect.sync(() => allowDowngrade),
    setAllowDowngrade: Effect.fn("ForkSourceUpdater.setAllowDowngrade")(function (value) {
      return Effect.sync(() => {
        allowDowngrade = value;
      });
    }),
    setFullChangelog: ignoreSetting,
    setDisableDifferentialDownload: ignoreSetting,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall: Effect.fn("ForkSourceUpdater.quitAndInstall")(function ({
      isSilent,
      isForceRunAfter,
    }) {
      return Effect.try({
        try: () => {
          if (installerPath === undefined || !NodeFS.existsSync(installerPath)) {
            throw new Error("The built installer is gone. Check for updates to build it again.");
          }
          // The same arguments electron-updater's NsisUpdater passes.
          const child = NodeChildProcess.spawn(
            installerPath,
            ["--updated", ...(isSilent ? ["/S"] : []), ...(isForceRunAfter ? ["--force-run"] : [])],
            { detached: true, stdio: "ignore" },
          );
          child.unref();
          setImmediate(() => {
            Electron.autoUpdater.emit("before-quit-for-update");
            Electron.app.quit();
          });
        },
        catch: (cause) =>
          new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
            channel: CHANNEL,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    }),
    on: Effect.fn("ForkSourceUpdater.on")(function (eventName, listener) {
      const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
      return Effect.acquireRelease(
        Effect.sync(() => {
          events.on(eventName, untypedListener);
        }),
        () =>
          Effect.sync(() => {
            events.removeListener(eventName, untypedListener);
          }),
      ).pipe(Effect.asVoid);
    }),
  });
};

const readForkUpdateSource = (): ForkUpdateSource | undefined => {
  if (!Electron.app.isPackaged) return undefined;
  try {
    return parseForkUpdateSource(
      NodeFS.readFileSync(NodePath.join(process.resourcesPath, "app-update.yml"), "utf8"),
    );
  } catch {
    return undefined;
  }
};

/** Builds made by fork-build-win.ps1 update from git; any other build keeps electron-updater. */
export const layer = Layer.suspend(() => {
  const source = readForkUpdateSource();
  return source === undefined
    ? ElectronUpdater.layer
    : Layer.succeed(ElectronUpdater.ElectronUpdater, make(source, Electron.app.getVersion()));
});
