import { describe, expect, it } from "vite-plus/test";

import {
  buildProgressOfLine,
  forkReleaseNote,
  newestStableTag,
  parseForkUpdateSource,
} from "./forkSource.ts";

describe("parseForkUpdateSource", () => {
  it("reads the file fork-build-win.ps1 writes", () => {
    expect(
      parseForkUpdateSource(
        "provider: fork-git\r\nrepo: C:\\Users\\me\\t3code\r\nbranch: no-telemetry\r\ndistro: Debian\r\n",
      ),
    ).toEqual({ repo: "C:\\Users\\me\\t3code", branch: "no-telemetry", distro: "Debian" });
  });

  it("ignores electron-updater feeds and incomplete files", () => {
    expect(parseForkUpdateSource("provider: github\nowner: pingdotgg\nrepo: t3code\n")).toBe(
      undefined,
    );
    expect(parseForkUpdateSource("provider: fork-git\nrepo: C:\\t3code\n")).toBe(undefined);
  });
});

describe("newestStableTag", () => {
  it("skips nightlies and orders by version, not text", () => {
    expect(
      newestStableTag(["v0.1.9", "v0.1.13", "v0.1.14-nightly.20261129.1", "v0.1.10", ""]),
    ).toBe("v0.1.13");
  });

  it("finds nothing without stable tags", () => {
    expect(newestStableTag(["v0.2.0-nightly.20261129.1"])).toBe(undefined);
  });
});

describe("forkReleaseNote", () => {
  it("lists each upstream commit that touched telemetry code", () => {
    expect(forkReleaseNote(["abc123 feat: new traces", "def456 fix: x", ""], "v0.1.13")).toBe(
      "- Review, touches telemetry code: abc123 feat: new traces\n- Review, touches telemetry code: def456 fix: x",
    );
  });

  it("says so when nothing touched telemetry code, or the range was unknown", () => {
    expect(forkReleaseNote([""], "v0.1.13")).toBe(
      "- No upstream commits since v0.1.13 touched telemetry code.",
    );
    expect(forkReleaseNote(undefined, "v0.1.13")).toContain("Could not compare with v0.1.13");
  });
});

describe("buildProgressOfLine", () => {
  it("moves progress on the build script's phase headers only", () => {
    expect(buildProgressOfLine("== Building the WSL runtime in Ubuntu")).toBe(20);
    expect(buildProgressOfLine("== Building the Windows installer")).toBe(60);
    expect(buildProgressOfLine("== Building abc123 feat: x")).toBe(undefined);
  });
});
