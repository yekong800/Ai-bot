import { randomInt, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { Access, Bot, BotDraft, BotStats, BotView, Role, Route } from "../shared/model";
import { botInfo, testFeishu } from "./channels/feishu";
import type { TestResult } from "./channels/types";
import { testWeCom } from "./channels/wecom";
import { BotRuntime } from "./runtime";
import type { ScanSessions } from "./scan";
import type { Store } from "./store";

export function expandHome(p: string): string {
  return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
}

function hint(value: string | undefined): string {
  return value ? `••••${value.slice(-4)}` : "";
}

export class BotManager {
  private runtimes = new Map<string, BotRuntime>();
  private paseoApi: PaseoApi | null = null;

  constructor(
    private readonly store: Store,
    private readonly scans: ScanSessions,
  ) {}

  get paseo(): PaseoApi | null {
    return this.paseoApi;
  }

  attachPaseo(paseo: PaseoApi | null | undefined) {
    if (paseo && !this.paseoApi) this.paseoApi = paseo;
  }

  private runtimeFor(bot: Bot): BotRuntime {
    let rt = this.runtimes.get(bot.id);
    if (!rt) {
      rt = new BotRuntime(bot, { store: this.store, paseo: () => this.paseoApi });
      this.runtimes.set(bot.id, rt);
    }
    rt.bot = bot;
    return rt;
  }

  async startAll(): Promise<void> {
    for (const bot of await this.store.bots()) {
      await this.runtimeFor(bot).start().catch((e) => console.error("[ai-bot] start failed", bot.name, e));
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runtimes.values()].map((rt) => rt.stop().catch(() => {})));
  }

  private async stats(id: string): Promise<BotStats> {
    const logs = await this.store.logs(id, 1000);
    const today = new Date().toDateString();
    const todays = logs.filter((l) => new Date(l.at).toDateString() === today);
    const replied = todays.filter((l) => l.status === "replied");
    const ms = replied.map((l) => l.ms ?? 0);
    return {
      today: todays.length,
      replied: replied.length,
      failed: todays.filter((l) => l.status === "failed").length,
      avgMs: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
      lastAt: logs[0]?.at ?? null,
    };
  }

  private async view(bot: Bot): Promise<BotView> {
    const rt = this.runtimeFor(bot);
    const accounts = await this.store.readJson<{ openId: string; name: string }[]>("dm-accounts.json", []);
    const linked = rt.bot.channel === "feishu" && rt.bot.ownerPlatformId ? accounts.find((a) => a.openId === rt.bot.ownerPlatformId) : undefined;
    return { ...rt.bot, status: rt.status, stats: await this.stats(bot.id), linkedDm: linked?.name ?? null };
  }

  async list(): Promise<{ bots: BotView[]; lastOwner: string | null }> {
    const bots = await this.store.bots();
    return { bots: await Promise.all(bots.map((b) => this.view(b))), lastOwner: (await this.store.meta()).lastOwner };
  }

  async get(id: string) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    return {
      bot: await this.view(bot),
      chats: (await this.store.mappings(id)).sort((a, b) => b.lastActive.localeCompare(a.lastActive)),
      logs: await this.store.logs(id, 200),
    };
  }

  async test(channel: Bot["channel"], credentials: Record<string, string>): Promise<TestResult> {
    if (channel === "feishu") {
      if (!credentials.appId || !credentials.appSecret) return { ok: false, platformName: null, error: "请填写 App ID 和 App Secret", warning: null };
      return testFeishu({ appId: credentials.appId.trim(), appSecret: credentials.appSecret.trim(), domain: credentials.domain === "lark" ? "lark" : "feishu" });
    }
    if (!credentials.botId || !credentials.secret) return { ok: false, platformName: null, error: "请填写 Bot ID 和 Secret", warning: null };
    return testWeCom({ botId: credentials.botId.trim(), secret: credentials.secret.trim(), wsUrl: credentials.wsUrl?.trim() || undefined });
  }

  private async checkRoute(route: Route): Promise<Route> {
    const cwd = expandHome(route.cwd.trim());
    const stat = await fs.stat(cwd).catch(() => null);
    if (!stat?.isDirectory()) throw new Error(`工作目录不存在：${cwd}`);
    if (!route.provider.includes("/")) throw new Error("请选择 Agent 使用的模型");
    return { ...route, cwd };
  }

  private async assertUniqueCredential(channel: Bot["channel"], key: string, exceptId?: string) {
    for (const bot of await this.store.bots()) {
      if (bot.id === exceptId || bot.channel !== channel) continue;
      const s = await this.store.secrets(bot.id);
      const existing = channel === "feishu" ? s?.appId : s?.botId;
      if (existing && existing === key)
        throw new Error(
          `这个${channel === "feishu" ? "飞书应用" : "机器人"}已经被「${bot.name}」使用。同一个应用只能接一处，否则消息会被随机分走。${channel === "feishu" ? `要更换它的凭据，请打开「${bot.name}」→ 设置 → 凭据 →「手填替换」。` : ""}`,
        );
    }
  }

  async create(draft: BotDraft): Promise<{ id: string }> {
    let credentials = Object.fromEntries(Object.entries(draft.credentials).map(([k, v]) => [k, v.trim()]));
    let ownerPlatformId: string | undefined;
    let domain: Bot["domain"];
    if (draft.scanSessionId) {
      const scanned = this.scans.take(draft.scanSessionId);
      if (!scanned) throw new Error("扫码结果已失效，请重新扫码");
      credentials = { appId: scanned.appId, appSecret: scanned.appSecret };
      ownerPlatformId = scanned.openId ?? undefined;
      domain = scanned.domain;
    } else if (draft.channel === "feishu") domain = credentials.domain === "lark" ? "lark" : "feishu";
    const mainKey = draft.channel === "feishu" ? credentials.appId : credentials.botId;
    const secretKey = draft.channel === "feishu" ? credentials.appSecret : credentials.secret;
    if (!mainKey || !secretKey) throw new Error("凭据不完整");
    await this.assertUniqueCredential(draft.channel, mainKey);
    const route = await this.checkRoute(draft.route);
    // Feishu bots carry the app's name from the open platform; WeCom does not expose one, so it is typed in.
    const name =
      draft.channel === "feishu"
        ? await botInfo({ appId: credentials.appId!, appSecret: credentials.appSecret!, domain })
            .then((i) => i.name)
            .catch(() => draft.name.trim())
        : draft.name.trim();

    const now = new Date().toISOString();
    const bot: Bot = {
      id: randomUUID(),
      name,
      owner: draft.owner.trim(),
      ownerPlatformId,
      channel: draft.channel,
      domain,
      enabled: true,
      role: draft.role,
      route,
      access: draft.access,
      credHint: hint(mainKey),
      claimCode: ownerPlatformId ? undefined : String(randomInt(100000, 1000000)),
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveSecrets(bot.id, credentials);
    await this.store.saveBots([...(await this.store.bots()), bot]);
    await this.store.saveMeta({ lastOwner: bot.owner });
    await this.runtimeFor(bot).start();
    return { id: bot.id };
  }

  async update(id: string, patch: { name?: string; owner?: string; role?: Role; route?: Route; access?: Access }) {
    const route = patch.route ? await this.checkRoute(patch.route) : undefined;
    // A Feishu bot's name is its app name; it is changed on the open platform, not here.
    const bot = await this.store.updateBot(id, (b) => ({ ...b, ...patch, ...(b.channel === "feishu" ? { name: b.name } : {}), ...(route ? { route } : {}) }));
    // Role and route changes apply to new messages; connection settings are unchanged.
    this.runtimeFor(bot);
    return { ok: true as const };
  }

  async setEnabled(id: string, enabled: boolean) {
    const bot = await this.store.updateBot(id, (b) => ({ ...b, enabled }));
    await this.runtimeFor(bot).start();
    return { ok: true as const };
  }

  /** Opens (or creates) the bot's own chat session in Buddy; returns its agent id. */
  async buddyChat(id: string): Promise<{ agentId: string }> {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    if (!this.paseoApi) throw new Error("插件还没有连上 Paseo，请稍后再试");
    return { agentId: await this.runtimeFor(bot).buddyChat() };
  }

  async reconnect(id: string) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    await this.runtimeFor(bot).start();
    return { ok: true as const };
  }

  async checkHealth(id: string) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    const s = await this.store.secrets(id);
    if (bot.channel === "feishu" && s?.appId && s.appSecret) await this.runtimeFor(bot).checkHealth({ appId: s.appId, appSecret: s.appSecret, domain: bot.domain });
    return { ok: true as const };
  }

  async replaceCredentials(id: string, credentials: Record<string, string>) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    const test = await this.test(bot.channel, credentials);
    if (!test.ok) throw new Error(test.error ?? "凭据测试未通过");
    const clean = Object.fromEntries(Object.entries(credentials).map(([k, v]) => [k, v.trim()]));
    const mainKey = bot.channel === "feishu" ? clean.appId : clean.botId;
    await this.assertUniqueCredential(bot.channel, mainKey!, id);
    await this.store.saveSecrets(id, clean);
    const next = await this.store.updateBot(id, (b) => ({ ...b, credHint: hint(mainKey) }));
    await this.runtimeFor(next).start();
    return { ok: true as const };
  }

  /** The ai-bot bot already using this Feishu app, if any. */
  async botForApp(appId: string): Promise<{ id: string; name: string } | null> {
    for (const bot of await this.store.bots()) {
      if (bot.channel !== "feishu") continue;
      if ((await this.store.secrets(bot.id))?.appId === appId) return { id: bot.id, name: bot.name };
    }
    return null;
  }

  /** Swap in the app from a scan. Keeps role, route, access and chat history; the owner follows the scanner. */
  async rescan(id: string, scanSessionId: string) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    if (bot.channel !== "feishu") throw new Error("只有飞书 Bot 支持扫码接入");
    const scanned = this.scans.take(scanSessionId);
    if (!scanned) throw new Error("扫码结果已失效，请重新扫码");
    await this.assertUniqueCredential("feishu", scanned.appId, id);
    await this.store.saveSecrets(id, { appId: scanned.appId, appSecret: scanned.appSecret });
    const next = await this.store.updateBot(id, (b) => ({
      ...b,
      domain: scanned.domain,
      credHint: hint(scanned.appId),
      ...(scanned.openId ? { ownerPlatformId: scanned.openId, claimCode: undefined } : {}),
      updatedAt: new Date().toISOString(),
    }));
    await this.runtimeFor(next).start();
    return { ok: true as const };
  }

  async resetChat(id: string, chatKey: string) {
    const bot = (await this.store.bots()).find((b) => b.id === id);
    if (!bot) throw new Error("Bot 不存在");
    await this.runtimeFor(bot).resetChat(chatKey);
    return { ok: true as const };
  }

  async remove(id: string, archiveAgents: boolean) {
    const rt = this.runtimes.get(id);
    await rt?.stop();
    this.runtimes.delete(id);
    if (archiveAgents && this.paseoApi) {
      for (const m of await this.store.mappings(id)) {
        if (m.agentId) await this.paseoApi.agents.ref(m.agentId).archive().catch(() => {});
      }
    }
    await this.store.saveBots((await this.store.bots()).filter((b) => b.id !== id));
    await this.store.saveSecrets(id, null);
    await this.store.saveMappings(id, null);
    await this.store.removeLogs(id);
    return { ok: true as const };
  }

  /** Selectable `provider/model` pairs from the daemon's provider snapshot. */
  async providers() {
    if (!this.paseoApi) return { models: [] };
    const snapshot = await this.paseoApi.providers.snapshot();
    const entries = (snapshot as { entries?: unknown[] }).entries ?? [];
    const models: { value: string; label: string; isDefault: boolean }[] = [];
    for (const raw of entries) {
      const e = raw as { provider?: string; enabled?: boolean; label?: string; models?: { id: string; label?: string; isSelectable?: boolean; isDefault?: boolean }[] };
      if (!e.provider || e.enabled === false) continue;
      for (const m of e.models ?? []) {
        if (m.isSelectable === false) continue;
        models.push({ value: `${e.provider}/${m.id}`, label: `${e.label ?? e.provider} · ${m.label ?? m.id}`, isDefault: Boolean(m.isDefault) });
      }
    }
    return { models };
  }

  async checkDirectory(p: string) {
    const resolved = expandHome(p.trim());
    const stat = await fs.stat(resolved).catch(() => null);
    return { exists: Boolean(stat?.isDirectory()), resolved };
  }
}
