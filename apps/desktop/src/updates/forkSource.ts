// Fork: pure parts of the git-backed updater in ../electron/ForkSourceUpdater.ts.
import { compareSemverVersions } from "@t3tools/shared/semver";

const FORK_UPDATE_PROVIDER = "fork-git";

export interface ForkUpdateSource {
  readonly repo: string;
  readonly branch: string;
  readonly distro: string;
}

/** Reads the app-update.yml that fork-build-win.ps1 bakes into the app. */
export function parseForkUpdateSource(raw: string): ForkUpdateSource | undefined {
  const entries = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(\w+):\s*(.+)$/.exec(line);
    if (match?.[1] && match[2]) entries.set(match[1], match[2].trim());
  }
  const repo = entries.get("repo");
  const branch = entries.get("branch");
  if (entries.get("provider") !== FORK_UPDATE_PROVIDER || !repo || !branch) return undefined;
  return { repo, branch, distro: entries.get("distro") ?? "Ubuntu" };
}

const STABLE_TAG = /^v\d+\.\d+\.\d+$/;

export function newestStableTag(tags: ReadonlyArray<string>): string | undefined {
  return tags
    .map((tag) => tag.trim())
    .filter((tag) => STABLE_TAG.test(tag))
    .toSorted((left, right) => compareSemverVersions(right.slice(1), left.slice(1)))[0];
}

/** Upstream paths whose changes can bring telemetry back; NO_TELEMETRY.md lists the same. */
export const TELEMETRY_PATHS = [
  "apps/server/src/telemetry",
  "apps/server/src/cloud",
  "packages/shared/src/relayTracing.ts",
  "apps/mobile/src/features/observability",
] as const;

/** Release notes for the update tooltip: the upstream commits to review before building. */
export function forkReleaseNote(
  telemetryCommits: ReadonlyArray<string> | undefined,
  fromTag: string,
): string {
  if (telemetryCommits === undefined) {
    return `- Could not compare with ${fromTag}. Review upstream's telemetry changes by hand.`;
  }
  const commits = telemetryCommits.map((line) => line.trim()).filter((line) => line.length > 0);
  if (commits.length === 0) return `- No upstream commits since ${fromTag} touched telemetry code.`;
  return commits.map((commit) => `- Review, touches telemetry code: ${commit}`).join("\n");
}

/** fork-build-win.ps1 announces its two long phases; the rest of the build sits between them. */
export function buildProgressOfLine(line: string): number | undefined {
  if (line.startsWith("== Building the WSL runtime")) return 20;
  if (line.startsWith("== Building the Windows installer")) return 60;
  return undefined;
}
