import { randomUUID } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import { CAPABILITIES, type Bot, type BotStatus, type ChatMapping, type ConnState, type LogEntry } from "../shared/model";
import { FeishuConnection, checkFeishuApp, permissionUrl } from "./channels/feishu";
import type { ChannelConnection, ChannelHooks, InboundMessage, ReplyHandle } from "./channels/types";
import { describeError } from "./channels/types";
import { WeComConnection } from "./channels/wecom";
import { setTurnSender } from "./dm/senders";
import { BUDDY_KEY, Dedupe, FIXED_KEY, RateLimiter, chatKeyOf, checkAccess, parseCommand } from "./policy";
import { helpText, promptFor, readyCapabilities, systemPrompt } from "./prompt";
import type { Store } from "./store";

const TURN_TIMEOUT_MS = 10 * 60_000;
const HEALTH_EVERY_MS = 30 * 60_000;

export interface RuntimeDeps {
  store: Store;
  paseo: () => PaseoApi | null;
  /** Test seam: builds the platform connection. Defaults to the real Feishu / WeCom clients. */
  connect?: (bot: Bot, secrets: Record<string, string>, hooks: ChannelHooks) => ChannelConnection;
  /** Test seam: checks the platform app's permissions and version. */
  checkApp?: typeof checkFeishuApp;
}

/** One bot: its platform connection and the path from an incoming message to an agent reply. */
export class BotRuntime {
  private conn: ChannelConnection | null = null;
  private dedupe = new Dedupe();
  private limiter = new RateLimiter();
  /** Serializes turns per agent so two chats never interleave on one session. */
  private queues = new Map<string, Promise<unknown>>();
  status: BotStatus = { state: "off", since: null, retries: 0, lastError: null, platformName: null, health: null };
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    public bot: Bot,
    private readonly deps: RuntimeDeps,
  ) {}

  private setState(state: ConnState, error?: string) {
    const prev = this.status.state;
    this.status = {
      ...this.status,
      state,
      since: state !== prev ? new Date().toISOString() : this.status.since,
      retries: state === "reconnecting" ? this.status.retries + 1 : state === "connected" ? this.status.retries : this.status.retries,
      lastError: error ?? (state === "connected" ? null : this.status.lastError),
      platformName: this.conn?.identity().name ?? this.status.platformName,
    };
    if (state !== prev) console.log(`[ai-bot] ${this.bot.name}: ${prev} → ${state}${error ? ` (${error})` : ""}`);
  }

  async start(): Promise<void> {
    await this.stop();
    if (!this.bot.enabled) {
      this.setState("off");
      return;
    }
    const secrets = await this.deps.store.secrets(this.bot.id);
    if (!secrets) {
      this.setState("failed", "没有找到凭据，请在「设置」里重新填写");
      return;
    }
    const hooks = {
      onMessage: (m: InboundMessage) => void this.onMessage(m).catch((e) => console.error("[ai-bot] message failed", describeError(e))),
      onState: (s: ConnState, e?: string) => this.setState(s, e),
      onEnterChat: (reply: (text: string) => Promise<void>) => {
        if (this.bot.role.welcome) void reply(this.bot.role.welcome).catch(() => {});
      },
    };
    this.status = { ...this.status, retries: 0, lastError: null };
    this.conn = this.deps.connect
      ? this.deps.connect(this.bot, secrets, hooks)
      : this.bot.channel === "feishu"
        ? new FeishuConnection({ appId: secrets.appId ?? "", appSecret: secrets.appSecret ?? "", domain: this.bot.domain }, hooks)
        : new WeComConnection({ botId: secrets.botId ?? "", secret: secrets.secret ?? "", wsUrl: secrets.wsUrl }, hooks);
    try {
      await this.conn.start();
    } catch (error) {
      this.setState("failed", describeError(error));
    }
    await this.syncName(this.conn.identity().name);
    if (this.bot.channel === "feishu") {
      const creds = { appId: secrets.appId ?? "", appSecret: secrets.appSecret ?? "", domain: this.bot.domain };
      void this.checkHealth(creds);
      this.healthTimer = setInterval(() => void this.checkHealth(creds), HEALTH_EVERY_MS);
    }
  }

  /** A Feishu bot is named after its app on the open platform; renaming happens there, and follows here. */
  private async syncName(platformName: string | null | undefined): Promise<void> {
    if (this.bot.channel !== "feishu" || !platformName || platformName === this.bot.name) return;
    console.log(`[ai-bot] ${this.bot.name}: renamed to platform name「${platformName}」`);
    this.bot = await this.deps.store.updateBot(this.bot.id, (b) => ({ ...b, name: platformName })).catch(() => this.bot);
  }

  /** Checks the app's permissions and published version; a connected bot can still be unable to receive. */
  async checkHealth(creds: { appId: string; appSecret: string; domain?: "feishu" | "lark" }): Promise<void> {
    const at = new Date().toISOString();
    try {
      const h = await (this.deps.checkApp ?? checkFeishuApp)(creds);
      const prev = this.bot.appVersion;
      const changed = prev && h.version && prev !== h.version ? { from: prev, to: h.version, at } : (this.status.health?.versionChanged ?? null);
      if (h.version && h.version !== prev) {
        if (prev) console.log(`[ai-bot] ${this.bot.name}: app version changed ${prev} → ${h.version}`);
        this.bot = await this.deps.store.updateBot(this.bot.id, (b) => ({ ...b, appVersion: h.version! })).catch(() => this.bot);
      }
      await this.syncName(h.name);
      if (h.missing.length) console.log(`[ai-bot] ${this.bot.name}: missing permissions: ${h.missing.join("、")}`);
      this.status = {
        ...this.status,
        health: { checkedAt: at, ok: h.missing.length === 0, missing: h.missing, fixUrl: h.missing.length ? permissionUrl(creds, h.missingScopes) : null, version: h.version, versionChanged: changed, error: null },
      };
    } catch (error) {
      this.status = { ...this.status, health: { checkedAt: at, ok: true, missing: [], fixUrl: null, version: this.bot.appVersion ?? null, versionChanged: null, error: describeError(error) } };
    }
  }

  async stop(): Promise<void> {
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    const conn = this.conn;
    this.conn = null;
    await conn?.stop();
    this.setState("off");
  }

  // Message pipeline -----------------------------------------------------------

  private async log(entry: LogEntry) {
    await this.deps.store.putLog(this.bot.id, entry).catch((e) => console.error("[ai-bot] log write failed", describeError(e)));
  }

  private async onMessage(message: InboundMessage): Promise<void> {
    const skip = (why: string) => console.log(`[ai-bot] ${this.bot.name}: skipped message (${why})`);
    if (!this.dedupe.firstTime(message.id)) return skip("duplicate");
    if (message.chatType === "group" && this.bot.access.requireMention && !message.mentioned) return skip("group message without @");
    if (!message.text) return skip("no text");

    const started = Date.now();
    const entry: LogEntry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      chatId: message.chatId,
      chatName: message.chatName,
      chatType: message.chatType,
      senderId: message.senderId,
      senderName: message.senderName,
      text: message.text.slice(0, 200),
      agentId: null,
      status: "pending",
      ms: null,
      steps: ["收到消息"],
      error: null,
    };
    const finish = async (patch: Partial<LogEntry>) => {
      Object.assign(entry, patch, { ms: Date.now() - started });
      await this.log(entry);
    };

    const command = parseCommand(message.text);
    if (command?.kind === "claim") return this.claim(message, command.code, finish);

    const access = checkAccess(this.bot, message);
    if (!access.allowed) {
      entry.steps.push(`权限：${access.reason}`);
      if (this.bot.access.denyReply) await this.quickReply(message, this.bot.access.denyReply);
      return finish({ status: "denied" });
    }
    entry.steps.push("权限通过");

    if (!this.limiter.allow(chatKeyOf(message), this.bot.access.perMinute)) {
      await this.quickReply(message, "消息太频繁了，请稍后再试。");
      return finish({ status: "denied", steps: [...entry.steps, "超过频率限制"] });
    }

    if (command) return this.runCommand(message, command.kind, finish);

    if (readyCapabilities(this.bot.role.capabilities).length === 0) {
      const caps = this.bot.role.capabilities.map((c) => CAPABILITIES[c].label).join("、");
      await this.quickReply(message, caps ? `这个机器人开通的能力（${caps}）还在开发中，暂时不能处理消息。` : "这个机器人还没有开通任何能力，请联系管理员在 Paseo 里配置。");
      return finish({ status: "ignored", steps: [...entry.steps, "没有可用能力"] });
    }

    await this.log(entry);
    let handle: ReplyHandle | null = null;
    try {
      handle = await this.conn!.reply(message, "思考中…");
      entry.steps.push("已回复「思考中」");
      const agentId = await this.ensureAgent(message);
      entry.agentId = agentId;
      entry.steps.push("已交给 Agent");
      await this.log(entry);
      const result = await this.enqueue(agentId, async () => {
        setTurnSender(agentId, { senderId: message.senderId, senderName: message.senderName });
        try {
          return await this.paseo().agents.ref(agentId).run(promptFor(message), { timeoutMs: TURN_TIMEOUT_MS });
        } finally {
          setTurnSender(agentId, null);
        }
      });
      if (result.status === "idle") {
        const text = result.lastMessage?.trim() || "（Agent 这一轮没有文字回复）";
        await handle.update(text, true);
        return finish({ status: "replied", steps: [...entry.steps, "回合结束", "已回复"] });
      }
      const why =
        result.status === "permission"
          ? "Agent 需要在 Paseo 里确认一个操作权限，确认后会继续。"
          : result.status === "timeout"
            ? "处理超时（10 分钟），Agent 可能还在运行，稍后发 /status 查看。"
            : `处理出错：${result.error ?? "未知错误"}`;
      await handle.update(why, true);
      return finish({ status: "failed", error: result.error ?? result.status, steps: [...entry.steps, why] });
    } catch (error) {
      const msg = describeError(error);
      await handle?.update(`处理出错：${msg}`, true).catch(() => {});
      return finish({ status: "failed", error: msg, steps: [...entry.steps, `出错：${msg}`] });
    }
  }

  private async quickReply(message: InboundMessage, text: string) {
    try {
      const h = await this.conn!.reply(message, text);
      // WeCom streams must be closed explicitly.
      await h.update(text, true);
    } catch (error) {
      console.error("[ai-bot] reply failed", describeError(error));
    }
  }

  private async claim(message: InboundMessage, code: string, finish: (p: Partial<LogEntry>) => Promise<void>) {
    if (!this.bot.claimCode || this.bot.claimCode !== code || message.chatType !== "p2p") {
      await this.quickReply(message, "认领码不对，或者已经认领过了。请在 Paseo 的 Bot 详情里查看认领码，并在私聊里发送。");
      return finish({ status: "command", steps: ["认领失败"] });
    }
    this.bot = await this.deps.store.updateBot(this.bot.id, (b) => ({
      ...b,
      ownerPlatformId: message.senderId,
      ownerPlatformName: message.senderName || message.senderId,
      claimCode: undefined,
    }));
    await this.quickReply(message, `已认领：${message.senderName || "你"} 是这个机器人的主人。`);
    return finish({ status: "command", steps: ["认领成功"] });
  }

  private async runCommand(message: InboundMessage, kind: "help" | "new" | "stop" | "status", finish: (p: Partial<LogEntry>) => Promise<void>) {
    const key = this.bot.route.mode === "fixed" ? FIXED_KEY : chatKeyOf(message);
    const mapping = (await this.deps.store.mappings(this.bot.id)).find((m) => m.chatKey === key);
    if (kind === "help") await this.quickReply(message, helpText(this.bot));
    if (kind === "new") {
      if (this.bot.route.mode === "fixed") await this.quickReply(message, "这个机器人所有会话共用一个 Agent，不能单独重开。可以请管理员在 Paseo 里重建。");
      else {
        await this.resetChat(key);
        await this.quickReply(message, "好的，下一条消息会开始新的对话。");
      }
    }
    if (kind === "stop") {
      if (mapping?.agentId) {
        await this.paseo().agents.ref(mapping.agentId).send("请立即停止当前任务，不用回复。", { activeTurnBehavior: "interrupt" }).catch(() => {});
        await this.quickReply(message, "已停止当前回复。");
      } else await this.quickReply(message, "当前没有进行中的任务。");
    }
    if (kind === "status") {
      let state = "还没有 Agent";
      if (mapping?.agentId) {
        const snap = await this.paseo().agents.ref(mapping.agentId).refresh().catch(() => null);
        state = snap ? `Agent ${snap.agent.status === "running" ? "正在处理" : "空闲"} · 工作区 ${snap.agent.cwd}` : "Agent 不可用";
      }
      await this.quickReply(message, `**${this.bot.name}** · ${state}`);
    }
    return finish({ status: "command", steps: [`命令 /${kind}`] });
  }

  private paseo(): PaseoApi {
    const p = this.deps.paseo();
    if (!p) throw new Error("插件还没有连上 Paseo，请稍后再试");
    return p;
  }

  private enqueue<T>(agentId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(agentId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.queues.set(agentId, next);
    return next;
  }

  /** Finds the agent for this chat, creating one in the bot's workspace when needed. */
  private ensureAgent(message: InboundMessage): Promise<string> {
    const fixed = this.bot.route.mode === "fixed";
    return this.agentFor(
      fixed ? FIXED_KEY : chatKeyOf(message),
      { chatId: message.chatId, chatName: fixed ? "全部会话" : message.chatName, chatType: fixed ? "group" : message.chatType },
      true,
    );
  }

  /**
   * The bot's own session in Buddy: a separate agent with the bot's role, workspace and model, opened in
   * Buddy's chat window. It never goes through the platform and does not share context with platform chats.
   */
  buddyChat(): Promise<string> {
    return this.agentFor(BUDDY_KEY, { chatId: BUDDY_KEY, chatName: "Buddy 会话", chatType: "p2p" }, false);
  }

  private async agentFor(key: string, chat: Pick<ChatMapping, "chatId" | "chatName" | "chatType">, countMessage: boolean): Promise<string> {
    const mappings = await this.deps.store.mappings(this.bot.id);
    let mapping = mappings.find((m) => m.chatKey === key);
    if (mapping?.agentId) {
      const snap = await this.paseo().agents.ref(mapping.agentId).refresh().catch(() => null);
      if (!snap || snap.agent.archivedAt) mapping.agentId = null;
    }
    if (!mapping?.agentId) {
      const handle = await this.paseo().agents.create({
        config: { provider: this.bot.route.provider, systemPrompt: systemPrompt(this.bot) },
        cwd: this.bot.route.cwd,
        title: `🤖 ${this.bot.name} · ${chat.chatName}`,
        labels: { "ai-bot/bot": this.bot.id, "ai-bot/chat": key },
      });
      mapping = { chatKey: key, ...chat, agentId: handle.id, lastActive: new Date().toISOString(), count: mapping?.count ?? 0 };
    }
    const next: ChatMapping = { ...mapping, lastActive: new Date().toISOString(), count: mapping.count + (countMessage ? 1 : 0) };
    await this.deps.store.saveMappings(this.bot.id, [...mappings.filter((m) => m.chatKey !== key), next]);
    return next.agentId!;
  }

  /** Forgets the chat's agent (archiving it) so the next message starts fresh. */
  async resetChat(chatKey: string): Promise<void> {
    const mappings = await this.deps.store.mappings(this.bot.id);
    const m = mappings.find((x) => x.chatKey === chatKey);
    if (m?.agentId) await this.paseo().agents.ref(m.agentId).archive().catch(() => {});
    await this.deps.store.saveMappings(this.bot.id, mappings.map((x) => (x.chatKey === chatKey ? { ...x, agentId: null } : x)));
  }
}
