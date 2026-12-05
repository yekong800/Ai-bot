#!/usr/bin/env node
// Install, update or remove the ai-bot Paseo plugin on this machine's daemon.
//
//   node ai-bot.mjs status
//   node ai-bot.mjs install   [--ref vX.Y.Z] [--yes]
//   node ai-bot.mjs update    [--ref vX.Y.Z] [--yes]
//   node ai-bot.mjs uninstall [--yes]
//   Common: --home <PASEO_HOME>   (default ~/.paseo)
//
// Without --yes, changing commands only print what they would do. The plugin's own data
// (~/.paseo/plugin-data/ai-bot-v2) is never touched: updates and removal keep it.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PLUGIN_ID = "ai-bot";
const REPO = "yekong800/Ai-bot";
const PLUGIN_PATH = "plugin";
const SOURCE = `github:${REPO}:${PLUGIN_PATH}`;
/** Updated on release; used when GitHub tags cannot be listed. */
const DEFAULT_REF = "v0.1.0";
const MIN_PASEO = [0, 15, 0];

const argv = process.argv.slice(2);
const cmd = argv.find((a) => !a.startsWith("--")) ?? "status";
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const yes = flag("yes");
const home = opt("home") ?? process.env.PASEO_HOME ?? join(homedir(), ".paseo");
const homeArgs = opt("home") ? ["--home", home] : [];
const env = { ...process.env, ...(opt("home") ? { PASEO_HOME: home } : {}) };
const dataDir = join(homedir(), ".paseo", "plugin-data", "ai-bot-v2");

const say = (s) => console.log(s);
const fail = (s) => { console.error(`✗ ${s}`); process.exit(1); };
const NETWORK = /SSL_ERROR_SYSCALL|SSL_connect|Could not resolve host|timed out|Connection reset|unable to access|ECONNRESET|ETIMEDOUT/i;
const sleep = (s) => execFileSync("sleep", [String(s)]);
/** Runs a command; network failures (common when reaching GitHub) are retried up to 3 times. */
const run = (bin, args, { quiet = false, unchanged = false } = {}) => {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return execFileSync(bin, args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 }).toString().trim();
    } catch (e) {
      last = (e.stderr ?? "").toString().trim() || e.message;
      if (!NETWORK.test(last) || attempt === 3) break;
      console.log(`· 连接 GitHub 失败，${attempt * 3} 秒后重试（${attempt}/2）`);
      sleep(attempt * 3);
    }
  }
  if (quiet) return null;
  const hint = NETWORK.test(last) ? "\n这是网络问题：这台机器暂时连不上 GitHub，稍后再试。"
    : /npm/.test(last) ? "\n安装依赖失败：确认运行 Daemon 的电脑装有 Node.js / npm，且能访问 npm 镜像。" : "";
  fail(`${bin} ${args.join(" ")} 失败：\n${last}${hint}${unchanged ? "\n插件仍是原来的状态，数据没有改动。" : ""}`);
};

function paseoVersion() {
  const out = run("paseo", ["--version"], { quiet: true });
  if (!out) fail("找不到 paseo 命令。请在运行 Paseo Daemon 的那台机器上执行，并确认 paseo 在 PATH 里。");
  const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) fail(`无法识别 paseo 版本：${out}`);
  const v = m.slice(1, 4).map(Number);
  const ok = v[0] > MIN_PASEO[0] || (v[0] === MIN_PASEO[0] && (v[1] > MIN_PASEO[1] || (v[1] === MIN_PASEO[1] && v[2] >= MIN_PASEO[2])));
  return { text: m[0], ok };
}

const npmVersion = () => run("npm", ["--version"], { quiet: true });

function installed() {
  const out = run("paseo", ["plugin", "ls", "--json", ...homeArgs], { quiet: true });
  if (out === null) fail("读取插件列表失败。请确认 Paseo Daemon 正在运行（paseo daemon status）。");
  let list;
  try { list = JSON.parse(out); } catch { fail("插件列表不是有效的 JSON。"); }
  if (!Array.isArray(list)) list = list.plugins ?? [];
  const p = list.find((x) => x.id === PLUGIN_ID);
  if (!p) return null;
  const remote = p.remote ?? p.installation?.identity?.remote ?? null;
  const fromGitHub = (p.source ?? p.installation?.identity?.kind) === "git" && typeof remote === "string" && remote.replace(/\.git$/, "").toLowerCase().endsWith(`github.com/${REPO}`.toLowerCase());
  const source = p.source ?? p.installation?.identity?.kind ?? (remote ? "git" : "directory");
  return { status: p.status, source: source === "directory" ? `目录 ${p.path ?? ""}`.trim() : source, remote, path: p.path, commit: p.commit ?? p.installation?.currentRevision ?? null, fromGitHub };
}

function latestTag() {
  const out = run("git", ["ls-remote", "--tags", `https://github.com/${REPO}.git`], { quiet: true });
  if (out) {
    const tags = [...out.matchAll(/refs\/tags\/(v\d+\.\d+\.\d+)$/gm)].map((m) => m[1]);
    tags.sort((a, b) => { const x = a.slice(1).split(".").map(Number), y = b.slice(1).split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
    if (tags.length) return { tag: tags.at(-1), online: true };
  }
  return { tag: DEFAULT_REF, online: false };
}

function verifyRunning() {
  for (let i = 0; i < 15; i++) {
    const p = installed();
    if (p?.status === "running") return p;
    sleep(1);
  }
  const logs = run("paseo", ["plugin", "logs", PLUGIN_ID, ...homeArgs], { quiet: true }) ?? "";
  fail(`插件没有进入运行状态。最近日志：\n${logs.split("\n").slice(-8).join("\n")}`);
}
const ref = () => { const r = opt("ref"); if (r && !/^v\d+\.\d+\.\d+$/.test(r)) fail(`版本格式应为 vX.Y.Z：${r}`); return r ?? null; };
const nextSteps = () => {
  say("下一步：");
  say("  1. 让使用这台 Daemon 的人重新加载 Kinyo Buddy / Paseo App，左侧栏打开「ai-bot」。");
  say("  2. 「Bot」里添加机器人：先选用途，再选飞书（可扫码创建）或企业微信，按向导填角色和使用范围。");
  say("  3. 不要复用已被其他程序用长连接收消息的飞书 App ID（例如 Team Work 部门助理），否则消息会被随机分走。");
  say("  4. 要代本人发飞书私信：「私信」里授权本人账号，再在会话里输入 /dm 开启。");
};
const confirmGate = (what) => {
  if (yes) return;
  say(`（演练）将要：${what}`);
  say("这会影响所有连接这台 Daemon 的人：插件带会话打开钩子，已打开的会话会在下次空闲时重新打开。确认后加 --yes 再运行一次。");
  process.exit(0);
};

const v = paseoVersion();
switch (cmd) {
  case "status": {
    const p = installed();
    const latest = latestTag();
    const npm = npmVersion();
    say(`Paseo 版本：${v.text}${v.ok ? "" : "（低于 0.15.0，无法安装）"}`);
    say(`npm：${npm ?? "未找到（安装时需要 npm 装 SDK）"}`);
    say(`最新发布：${latest.tag}${latest.online ? "" : "（暂时连不上 GitHub，显示的是内置默认版本）"}`);
    if (!p) say("ai-bot：未安装");
    else {
      say(`ai-bot：${p.status}，来源 ${p.source}${p.remote ? `（${p.remote}）` : ""}，提交 ${p.commit ? p.commit.slice(0, 7) : "-"}`);
      if (!p.fromGitHub) say("提示：不是从 GitHub 安装的，update 不可用。");
    }
    say(`数据：${existsSync(dataDir) ? `${dataDir}（已有机器人配置，更新和卸载都会保留）` : "尚无"}`);
    break;
  }
  case "install": {
    if (!v.ok) fail(`Paseo ${v.text} 太旧，需要 0.15.0 或更高。`);
    if (!npmVersion()) fail("找不到 npm。安装时 Paseo 要用 npm 装飞书 / 企业微信 SDK，请先装好 Node.js。");
    const p = installed();
    if (p) fail(`已经安装（${p.status}，来源 ${p.source}）。升级请用 update。`);
    const target = ref() ?? latestTag().tag;
    confirmGate(`从 ${SOURCE} 安装 ${target}（Paseo 会在插件目录运行 npm ci 装 SDK，约需一两分钟）`);
    run("paseo", ["plugin", "install", SOURCE, "--ref", target, ...homeArgs], { unchanged: true });
    const now = verifyRunning();
    say(`✓ 已安装 ${target}（提交 ${now.commit?.slice(0, 7) ?? "-"}），状态 running`);
    if (existsSync(dataDir)) say(`· 沿用本机已有的机器人配置：${dataDir}`);
    nextSteps();
    break;
  }
  case "update": {
    const p = installed();
    if (!p) fail("还没有安装。请用 install。");
    if (!p.fromGitHub) fail(`当前来源是 ${p.source}${p.remote ? `（${p.remote}）` : ""}，不是 GitHub，无法用 update。`);
    const target = ref() ?? latestTag().tag;
    confirmGate(`把 ai-bot 更新到 ${target}（机器人配置和凭据保留）`);
    run("paseo", ["plugin", "update", PLUGIN_ID, "--ref", target, ...homeArgs], { unchanged: true });
    const now = verifyRunning();
    say(`✓ 已更新到 ${target}（提交 ${now.commit?.slice(0, 7) ?? "-"}），数据保留`);
    say("让使用这台 Daemon 的人重新加载 App 即可看到新版本。");
    break;
  }
  case "uninstall": {
    const p = installed();
    if (!p) { say("没有安装，无需卸载。"); break; }
    confirmGate("移除 ai-bot 插件（所有机器人随之下线；机器人配置和凭据留在本机数据目录）");
    run("paseo", ["plugin", "remove", PLUGIN_ID, ...homeArgs]);
    say("✓ 已移除 ai-bot 插件，机器人已下线");
    if (existsSync(dataDir)) say(`机器人配置和凭据仍在 ${dataDir}，重新安装后自动沿用；要彻底清除请自己删除这个目录。`);
    break;
  }
  default:
    fail(`未知命令：${cmd}。可用：status、install、update、uninstall`);
}
