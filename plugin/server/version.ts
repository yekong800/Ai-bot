import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, promises as fs } from "node:fs";
import path from "node:path";
import { RELEASE_REPO, type InstallKind, type UpdateRecord, type VersionState } from "../shared/version";
import type { Store } from "./store";

const PLUGIN_ID = "ai-bot";
/** A manual check reuses a result younger than this. */
const CHECK_TTL = 30 * 60_000;
const CHECK_EVERY = 6 * 3600_000;
const UPDATE_TIMEOUT = 15 * 60_000;
/** After `paseo plugin update` exits 0 the daemon still restarts the plugin; allow it this long. */
const RESTART_GRACE = 3 * 60_000;
const UPDATE_FILE = "update.json";

export type Release = { tag: string; commit: string | null };
export type InstallInfo = { kind: InstallKind; source: string | null; revision: string | null };

export function compareVersions(a: string, b: string): number {
  const x = a.replace(/^v/, "").split(".").map(Number);
  const y = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const byVersion = (a: Release, b: Release) => compareVersions(a.tag, b.tag);

/** Release tags from `git ls-remote --tags`; annotated tags resolve to the commit they point at. */
export function parseTags(lsRemote: string): Release[] {
  const tags = new Map<string, string>();
  for (const line of lsRemote.split("\n")) {
    const m = line.trim().match(/^([0-9a-f]{40})\s+refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/);
    if (m && (m[3] || !tags.has(m[2]))) tags.set(m[2], m[1]);
  }
  return [...tags].map(([tag, commit]) => ({ tag, commit })).sort(byVersion);
}

/** Release tags from the GitHub REST API (`/repos/{repo}/tags`). */
export function parseApiTags(json: unknown): Release[] {
  if (!Array.isArray(json)) return [];
  return json
    .filter((t): t is { name: string; commit?: { sha?: string } } => typeof t?.name === "string" && /^v\d+\.\d+\.\d+$/.test(t.name))
    .map((t) => ({ tag: t.name, commit: t.commit?.sha ?? null }))
    .sort(byVersion);
}

export function isReleaseRemote(remote: string | null): boolean {
  if (!remote) return false;
  const repo = RELEASE_REPO.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`github\\.com[/:]${repo}(\\.git)?/?$`, "i").test(remote.trim());
}

/** The paseo CLI shipped inside the app bundle that runs this plugin (Kinyo Buddy / Paseo), so it matches the daemon. */
export function bundledCli(execPath: string, exists: (p: string) => boolean = existsSync): string | null {
  const app = execPath.match(/^(.*?\.app)\/Contents\//)?.[1];
  const cli = app ? path.join(app, "Contents", "Resources", "bin", "paseo") : null;
  return cli && exists(cli) ? cli : null;
}

/** This plugin's entry in `paseo plugin ls --json`. */
export function parseInstall(json: unknown): InstallInfo | null {
  const list: unknown[] = Array.isArray(json) ? json : ((json as { plugins?: unknown[] })?.plugins ?? []);
  const p = list.find((x) => (x as { id?: string })?.id === PLUGIN_ID) as
    | { path?: string; commit?: string; installation?: { identity?: Record<string, string>; currentRevision?: string } }
    | undefined;
  if (!p) return null;
  const id = p.installation?.identity ?? {};
  const kind: InstallKind = id.kind === "git" || id.kind === "directory" || id.kind === "npm" ? id.kind : "unknown";
  const source = kind === "git" ? (id.remote ?? null) : kind === "directory" ? (id.path ?? p.path ?? null) : (id.package ?? id.name ?? null);
  return { kind, source, revision: p.installation?.currentRevision ?? p.commit ?? null };
}

/** CHANGELOG sections for versions after `from` up to and including `to` (headings `## vX.Y.Z …`). */
export function releaseNotes(changelog: string, from: string, to: string): string | null {
  const sections = changelog.split(/^## /m).slice(1).filter((s) => {
    const v = s.match(/^v?(\d+\.\d+\.\d+)/)?.[1];
    return v !== undefined && compareVersions(v, from) > 0 && compareVersions(v, to) <= 0;
  });
  return sections.length ? sections.map((s) => `## ${s.trim()}`).join("\n\n") : null;
}

export interface VersionDeps {
  run(bin: string, args: string[]): Promise<string>;
  fetchText(url: string): Promise<string>;
  /** Starts `paseo plugin update` detached: the daemon restarts this plugin while it runs. */
  spawnUpdate(cli: string, tag: string, logFile: string, exitFile: string): void;
  cli(): string | null;
  now(): number;
}

const defaultDeps: VersionDeps = {
  run: (bin, args) =>
    new Promise((resolve, reject) =>
      execFile(bin, args, { timeout: 30_000, maxBuffer: 4 << 20 }, (error, stdout, stderr) =>
        error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(String(stdout)),
      ),
    ),
  fetchText: async (url) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("请求超时")), 20_000)));
    try {
      const res = await Promise.race([fetch(url, { headers: { "User-Agent": "ai-bot-plugin", Accept: "application/vnd.github+json" } }), timeout]);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await Promise.race([res.text(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  },
  spawnUpdate: (cli, tag, logFile, exitFile) => {
    const out = openSync(logFile, "w");
    try {
      const child = spawn("/bin/sh", ["-c", '"$0" "$@"; echo $? > "$AI_BOT_UPDATE_EXIT"', cli, "plugin", "update", PLUGIN_ID, "--ref", tag, "--json"], {
        detached: true,
        stdio: ["ignore", out, out],
        env: { ...process.env, AI_BOT_UPDATE_EXIT: exitFile },
      });
      child.on("error", (e) => void fs.writeFile(exitFile, `spawn: ${e.message}\n`));
      child.unref();
    } finally {
      closeSync(out);
    }
  },
  cli: () => {
    const bundled = bundledCli(process.execPath);
    if (bundled) return bundled;
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) if (dir && existsSync(path.join(dir, "paseo"))) return path.join(dir, "paseo");
    return null;
  },
  now: () => Date.now(),
};

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 160);

/** Checks GitHub for newer ai-bot releases and updates this daemon's copy through `paseo plugin update`. */
export class VersionService {
  private releases: Release[] | null = null;
  private notes: string | null = null;
  private checkedAt: number | null = null;
  private checkError: string | null = null;
  private inflight: Promise<void> | null = null;
  private installCache: { at: number; info: InstallInfo } | null = null;
  private timers: { first?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> } = {};

  constructor(
    private store: Store,
    readonly current: string,
    private deps: VersionDeps = defaultDeps,
  ) {}

  static async readCurrent(pluginDirectory: string | undefined): Promise<string> {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(pluginDirectory ?? process.cwd(), "package.json"), "utf8")) as { version?: string };
      return pkg.version ?? "0.0.0";
    } catch {
      return "0.0.0";
    }
  }

  start() {
    const tick = () => void this.check().catch(() => undefined);
    this.timers = { first: setTimeout(tick, 30_000), every: setInterval(tick, CHECK_EVERY) };
    for (const t of Object.values(this.timers)) (t as { unref?: () => void }).unref?.();
  }

  stop() {
    clearTimeout(this.timers.first);
    clearInterval(this.timers.every);
    this.timers = {};
  }

  private file(name: string) {
    return path.join(this.store.dir, name);
  }

  /** Asks GitHub for release tags (git first, then the REST API) and the notes of what is new. */
  check(): Promise<void> {
    this.inflight ??= (async () => {
      try {
        let releases: Release[] = [];
        let gitError: unknown = null;
        try {
          releases = parseTags(await this.deps.run("git", ["ls-remote", "--tags", `https://github.com/${RELEASE_REPO}.git`]));
        } catch (e) {
          gitError = e;
        }
        if (!releases.length) {
          try {
            releases = parseApiTags(JSON.parse(await this.deps.fetchText(`https://api.github.com/repos/${RELEASE_REPO}/tags?per_page=100`)));
          } catch (e) {
            throw gitError ?? e;
          }
        }
        if (!releases.length) throw new Error("GitHub 上还没有发布版本");
        const latest = releases.at(-1)!.tag;
        let notes: string | null = null;
        if (compareVersions(latest, this.current) > 0) {
          notes = await this.deps
            .fetchText(`https://raw.githubusercontent.com/${RELEASE_REPO}/${latest}/CHANGELOG.md`)
            .then((md) => releaseNotes(md, this.current, latest))
            .catch(() => null);
        }
        this.releases = releases;
        this.notes = notes;
        this.checkError = null;
      } catch (e) {
        this.checkError = `连不上 GitHub：${short(e)}`;
      } finally {
        this.checkedAt = this.deps.now();
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private async install(): Promise<InstallInfo> {
    const now = this.deps.now();
    if (this.installCache && now - this.installCache.at < 60_000) return this.installCache.info;
    const cli = this.deps.cli();
    let info: InstallInfo = { kind: "unknown", source: null, revision: null };
    if (cli) {
      try {
        info = parseInstall(JSON.parse(await this.deps.run(cli, ["plugin", "ls", "--json"]))) ?? info;
      } catch {
        // Leave as unknown: the state then says why updating is not offered.
      }
    }
    this.installCache = { at: now, info };
    return info;
  }

  private async logTail(): Promise<string> {
    const log = await fs.readFile(this.file("update.log"), "utf8").catch(() => "");
    return log.trim().split("\n").filter(Boolean).slice(-8).join("\n").slice(-600);
  }

  /** The last update, settled from its exit file and the version now running. */
  private async updateRecord(): Promise<UpdateRecord | null> {
    const rec = await this.store.readJson<UpdateRecord | null>(UPDATE_FILE, null);
    if (!rec || rec.state !== "running") return rec;
    const now = this.deps.now();
    const finishedAt = new Date(now).toISOString();
    let next: UpdateRecord | null = null;
    if (compareVersions(this.current, rec.target) >= 0) next = { ...rec, state: "done", finishedAt, message: null };
    else {
      const exit = await fs.stat(this.file("update.exit")).catch(() => null);
      const code = exit ? (await fs.readFile(this.file("update.exit"), "utf8")).trim() : null;
      if (code !== null && code !== "0") next = { ...rec, state: "failed", finishedAt, message: `更新失败，ai-bot 仍是 v${this.current}。${await this.logTail()}`.trim() };
      else if (code === "0" && exit && now - exit.mtimeMs > RESTART_GRACE)
        next = { ...rec, state: "failed", finishedAt, message: `更新命令已完成，但运行中的 ai-bot 仍是 v${this.current}。请在 Paseo 的插件设置里重新加载 ai-bot。` };
      else if (now - Date.parse(rec.startedAt) > UPDATE_TIMEOUT)
        next = { ...rec, state: "failed", finishedAt, message: `超过 15 分钟没有完成，ai-bot 仍是 v${this.current}。${await this.logTail()}`.trim() };
    }
    if (!next) return rec;
    await this.store.writeJson(UPDATE_FILE, next);
    return next;
  }

  async state(refresh = false): Promise<VersionState> {
    if (refresh ? !this.checkedAt || this.deps.now() - this.checkedAt > 10_000 : !this.checkedAt) await this.check();
    else if (this.deps.now() - this.checkedAt! > CHECK_TTL) void this.check();
    const install = await this.install();
    const latest = this.releases?.at(-1) ?? null;
    const cli = this.deps.cli();
    const cannotUpdateReason = !cli
      ? "找不到 Paseo 命令行（paseo），不能在线更新。"
      : install.kind === "directory"
        ? `ai-bot 是从本地目录加载的（${install.source ?? "未知目录"}），属于开发安装，不能在线更新。要在线更新，请用组织工具「ai-bot」改为从 GitHub 安装。`
        : install.kind === "git" && !isReleaseRemote(install.source)
          ? `ai-bot 是从 ${install.source ?? "未知仓库"} 安装的，不是发布仓库 github.com/${RELEASE_REPO}，不能在线更新。`
          : install.kind !== "git"
            ? "无法确认 ai-bot 的安装来源，不能在线更新。"
            : null;
    return {
      current: this.current,
      install,
      latest: latest ? { tag: latest.tag, notes: this.notes } : null,
      updateAvailable: latest ? compareVersions(latest.tag, this.current) > 0 : false,
      checkedAt: this.checkedAt ? new Date(this.checkedAt).toISOString() : null,
      checkError: this.checkError,
      canUpdate: cannotUpdateReason === null,
      cannotUpdateReason,
      update: await this.updateRecord(),
    };
  }

  async update(tag: string): Promise<{ ok: true }> {
    const st = await this.state();
    if (st.update?.state === "running") throw new Error(`已经在更新到 ${st.update.target}，请等它完成。`);
    if (!st.canUpdate) throw new Error(st.cannotUpdateReason ?? "当前安装方式不支持在线更新。");
    if (!this.releases?.some((r) => r.tag === tag)) await this.check();
    if (!this.releases?.some((r) => r.tag === tag)) throw new Error(this.checkError ?? `GitHub 上没有 ${tag} 这个版本。`);
    if (compareVersions(tag, this.current) <= 0) throw new Error(`当前已是 v${this.current}，不需要更新到 ${tag}。`);
    await fs.rm(this.file("update.exit"), { force: true });
    const now = new Date(this.deps.now()).toISOString();
    await this.store.writeJson(UPDATE_FILE, { state: "running", target: tag, from: `v${this.current}`, startedAt: now, finishedAt: null, message: null } satisfies UpdateRecord);
    this.deps.spawnUpdate(this.deps.cli()!, tag, this.file("update.log"), this.file("update.exit"));
    console.log(`[ai-bot] online update v${this.current} → ${tag} started`);
    return { ok: true };
  }
}
