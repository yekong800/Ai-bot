import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "./store";
import { VersionService, bundledCli, compareVersions, isReleaseRemote, parseApiTags, parseInstall, parseTags, releaseNotes, type VersionDeps } from "./version";

const SHA = (c: string) => c.repeat(40);

describe("version helpers", () => {
  it("compares versions numerically", () => {
    expect(compareVersions("v0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "v0.2.0")).toBe(0);
    expect(compareVersions("v0.1.9", "v0.2.0")).toBeLessThan(0);
  });

  it("reads release tags from ls-remote, preferring the peeled commit of annotated tags", () => {
    const out = [`${SHA("a")}\trefs/tags/v0.2.0`, `${SHA("b")}\trefs/tags/v0.2.0^{}`, `${SHA("c")}\trefs/tags/v0.10.0`, `${SHA("d")}\trefs/tags/test`].join("\n");
    expect(parseTags(out)).toEqual([
      { tag: "v0.2.0", commit: SHA("b") },
      { tag: "v0.10.0", commit: SHA("c") },
    ]);
    expect(parseApiTags([{ name: "v0.3.0", commit: { sha: "x" } }, { name: "nightly" }, { name: "v0.1.0" }]).map((r) => r.tag)).toEqual(["v0.1.0", "v0.3.0"]);
  });

  it("only treats the release repo as updatable", () => {
    expect(isReleaseRemote("https://github.com/yekong800/Ai-bot.git")).toBe(true);
    expect(isReleaseRemote("git@github.com:yekong800/ai-bot")).toBe(true);
    expect(isReleaseRemote("https://github.com/someone/Ai-bot.git")).toBe(false);
    expect(isReleaseRemote("file:///Users/me/ai-bot")).toBe(false);
  });

  it("finds the paseo CLI inside the app bundle that runs the plugin", () => {
    const exec = "/Applications/Kinyo Buddy.app/Contents/Frameworks/Kinyo Buddy Helper.app/Contents/MacOS/Kinyo Buddy Helper";
    expect(bundledCli(exec, () => true)).toBe("/Applications/Kinyo Buddy.app/Contents/Resources/bin/paseo");
    expect(bundledCli(exec, () => false)).toBeNull();
    expect(bundledCli("/usr/local/bin/node", () => true)).toBeNull();
  });

  it("reads the install source from plugin ls", () => {
    const git = { id: "ai-bot", installation: { identity: { kind: "git", remote: "https://github.com/yekong800/Ai-bot.git", pluginPath: "plugin" }, currentRevision: "abc" } };
    expect(parseInstall([{ id: "other" }, git])).toEqual({ kind: "git", source: "https://github.com/yekong800/Ai-bot.git", revision: "abc" });
    expect(parseInstall([{ id: "ai-bot", path: "/x", installation: { identity: { kind: "directory", path: "/x" } } }])).toEqual({ kind: "directory", source: "/x", revision: null });
    expect(parseInstall([])).toBeNull();
  });

  it("picks the changelog sections between the running and the latest version", () => {
    const md = "# 更新记录\n\n## v0.3.0 · 2026-12-20\n- 三\n\n## v0.2.0\n- 二\n\n## v0.1.0\n- 一\n";
    expect(releaseNotes(md, "0.1.0", "v0.3.0")).toBe("## v0.3.0 · 2026-12-20\n- 三\n\n## v0.2.0\n- 二");
    expect(releaseNotes(md, "0.3.0", "v0.3.0")).toBeNull();
  });
});

describe("VersionService", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function setup(current: string, opts: { install?: object; tags?: string; now?: () => number } = {}) {
    dir = await mkdtemp(path.join(os.tmpdir(), "ai-bot-version-"));
    const spawned: string[] = [];
    const deps: VersionDeps = {
      run: async (bin, args) => {
        if (bin === "git") {
          if (opts.tags === undefined) throw new Error("SSL_ERROR_SYSCALL");
          return opts.tags;
        }
        expect(args).toEqual(["plugin", "ls", "--json"]);
        return JSON.stringify([{ id: "ai-bot", ...(opts.install ?? { installation: { identity: { kind: "git", remote: "https://github.com/yekong800/Ai-bot.git" } } }) }]);
      },
      fetchText: async (url) => {
        if (url.includes("api.github.com")) throw new Error("HTTP 403");
        return "## v0.3.0\n- 在线更新\n";
      },
      spawnUpdate: (_cli, tag) => void spawned.push(tag),
      cli: () => "/app/paseo",
      now: opts.now ?? (() => Date.now()),
    };
    const store = new Store(dir);
    return { store, spawned, svc: new VersionService(store, current, deps) };
  }

  it("reports a newer release with its notes and starts a confirmed update", async () => {
    const { svc, spawned, store } = await setup("0.2.0", { tags: `${SHA("a")}\trefs/tags/v0.2.0\n${SHA("b")}\trefs/tags/v0.3.0` });
    const st = await svc.state(true);
    expect(st).toMatchObject({ current: "0.2.0", latest: { tag: "v0.3.0", notes: "## v0.3.0\n- 在线更新" }, updateAvailable: true, canUpdate: true, checkError: null });
    await svc.update("v0.3.0");
    expect(spawned).toEqual(["v0.3.0"]);
    expect((await svc.state()).update).toMatchObject({ state: "running", target: "v0.3.0", from: "v0.2.0" });
    await expect(svc.update("v0.3.0")).rejects.toThrow("已经在更新");
    // The daemon restarts the plugin with the new version: the record settles as done.
    const after = new VersionService(store, "0.3.0", (svc as unknown as { deps: VersionDeps }).deps);
    expect((await after.state()).update).toMatchObject({ state: "done", target: "v0.3.0" });
  });

  it("explains why a directory install cannot update online, and when GitHub is unreachable", async () => {
    const { svc } = await setup("0.2.0", { install: { installation: { identity: { kind: "directory", path: "/dev/ai-bot/plugin" } } } });
    const st = await svc.state(true);
    expect(st.canUpdate).toBe(false);
    expect(st.cannotUpdateReason).toContain("/dev/ai-bot/plugin");
    expect(st.checkError).toContain("连不上 GitHub");
    expect(st.latest).toBeNull();
    await expect(svc.update("v0.3.0")).rejects.toThrow("本地目录");
  });

  it("marks a failed update with the command output", async () => {
    const now = Date.now();
    const { svc, store } = await setup("0.2.0", { tags: `${SHA("b")}\trefs/tags/v0.3.0`, now: () => now });
    await svc.update("v0.3.0");
    await writeFile(path.join(store.dir, "update.log"), "Error: npm ci failed\n");
    await writeFile(path.join(store.dir, "update.exit"), "1\n");
    expect((await svc.state()).update).toMatchObject({ state: "failed", message: expect.stringContaining("npm ci failed") });
    // A later attempt is allowed again; a success whose restart never happens times out with a hint.
    await svc.update("v0.3.0");
    await writeFile(path.join(store.dir, "update.exit"), "0\n");
    const old = new Date(now - 4 * 60_000);
    await utimes(path.join(store.dir, "update.exit"), old, old);
    expect((await svc.state()).update).toMatchObject({ state: "failed", message: expect.stringContaining("重新加载") });
  });
});
