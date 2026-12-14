import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultAccess, roleFromTemplate, type Bot } from "../shared/model";
import type { ChannelConnection, ChannelHooks, InboundMessage } from "./channels/types";
import { BotRuntime } from "./runtime";
import { Store } from "./store";

class FakeConn implements ChannelConnection {
  replies: { to: string; text: string; done: boolean }[] = [];
  constructor(public hooks: ChannelHooks) {}
  async start() {
    this.hooks.onState("connected");
  }
  async stop() {}
  identity() {
    return { name: "测试机器人", id: "ou_bot" };
  }
  async reply(m: InboundMessage, placeholder: string) {
    this.replies.push({ to: m.id, text: placeholder, done: false });
    return { update: async (text: string, done: boolean) => void this.replies.push({ to: m.id, text, done }) };
  }
}

function fakePaseo() {
  const created: { cwd: string; title?: string; systemPrompt?: string; labels?: Record<string, string> }[] = [];
  const prompts: { agentId: string; text: string }[] = [];
  const paseo = {
    agents: {
      create: async (o: { cwd: string; title?: string; config: { systemPrompt?: string }; labels?: Record<string, string> }) => {
        created.push({ cwd: o.cwd, title: o.title, systemPrompt: o.config.systemPrompt, labels: o.labels });
        return { id: `agent-${created.length}` };
      },
      ref: (agentId: string) => ({
        refresh: async () => ({ agent: { status: "idle", cwd: "/tmp", archivedAt: null } }),
        run: async (text: string) => {
          prompts.push({ agentId, text });
          return { status: "idle", final: null, error: null, lastMessage: `回答：${text.split("\n")[1]}` };
        },
        send: async () => {},
        archive: async () => ({ archivedAt: "x" }),
      }),
    },
  };
  return { paseo, created, prompts };
}

function bot(patch: Partial<Bot> = {}): Bot {
  return {
    id: "b1",
    name: "研发助手",
    owner: "夜空",
    channel: "feishu",
    enabled: true,
    role: roleFromTemplate("dev"),
    route: { mode: "per_chat", cwd: "/tmp", provider: "claude/claude-opus-5-5" },
    access: defaultAccess("owner"),
    credHint: "",
    claimCode: "123456",
    createdAt: "",
    updatedAt: "",
    ...patch,
  };
}

const msg = (id: string, text: string, patch: Partial<InboundMessage> = {}): InboundMessage => ({
  id,
  chatId: "oc_p2p",
  chatType: "p2p",
  chatName: "私聊 · 夜空",
  senderId: "ou_me",
  senderName: "夜空",
  text,
  mentioned: true,
  ...patch,
});

const settle = () => new Promise((r) => setTimeout(r, 30));

describe("BotRuntime", () => {
  let dir = "";
  let store: Store;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ai-bot-rt-"));
    store = new Store(dir);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  let health = { missing: [] as string[], missingScopes: [] as string[], version: "1.0.6", versionCount: 3, name: null as string | null };

  async function setup(b: Bot) {
    await store.saveBots([b]);
    await store.saveSecrets(b.id, { appId: "cli_x", appSecret: "s" });
    const p = fakePaseo();
    let conn!: FakeConn;
    const rt = new BotRuntime(b, {
      store,
      paseo: () => p.paseo as never,
      connect: (_b, _s, hooks) => (conn = new FakeConn(hooks)),
      checkApp: async () => health,
    });
    await rt.start();
    return { rt, conn, ...p };
  }

  it("refuses before claim, claims with the code, then answers through a new agent", async () => {
    const { rt, conn, created, prompts } = await setup(bot());
    expect(rt.status.state).toBe("connected");

    conn.hooks.onMessage(msg("m1", "你好"));
    await settle();
    expect(created).toHaveLength(0);

    conn.hooks.onMessage(msg("m2", "认领 123456"));
    await settle();
    expect(rt.bot.ownerPlatformId).toBe("ou_me");
    expect((await store.bots())[0]!.claimCode).toBeUndefined();

    conn.hooks.onMessage(msg("m3", "跑一下测试"));
    await settle();
    expect(created).toHaveLength(1);
    expect(created[0]!.labels).toEqual({ "ai-bot/bot": "b1", "ai-bot/chat": "u:ou_me" });
    expect(created[0]!.systemPrompt).toContain("研发助手");
    expect(prompts[0]!.text).toBe("[来自 夜空 · 私聊]\n跑一下测试");
    expect(conn.replies.at(-1)).toEqual({ to: "m3", text: "回答：跑一下测试", done: true });

    // Same chat reuses the agent; redelivered events are dropped.
    conn.hooks.onMessage(msg("m4", "再来"));
    conn.hooks.onMessage(msg("m4", "再来"));
    await settle();
    expect(created).toHaveLength(1);
    expect(prompts).toHaveLength(2);

    const logs = await store.logs("b1");
    expect(logs.map((l) => l.status)).toEqual(["replied", "replied", "command", "denied"]);
  });

  it("ignores group messages without a mention and answers /help without an agent", async () => {
    const { conn, created } = await setup(bot({ ownerPlatformId: "ou_me", access: defaultAccess("everyone") }));
    conn.hooks.onMessage(msg("g1", "大家好", { chatType: "group", chatId: "oc_g", mentioned: false }));
    conn.hooks.onMessage(msg("g2", "/help", { chatType: "group", chatId: "oc_g" }));
    await settle();
    expect(created).toHaveLength(0);
    expect(conn.replies.some((r) => r.to === "g2" && r.text.includes("研发助手"))).toBe(true);
    expect(conn.replies.some((r) => r.to === "g1")).toBe(false);
  });

  it("a bot whose capabilities are not ready says so instead of calling an agent", async () => {
    const { conn, created } = await setup(bot({ ownerPlatformId: "ou_me", role: roleFromTemplate("issues") }));
    conn.hooks.onMessage(msg("x1", "记一个问题"));
    await settle();
    expect(created).toHaveLength(0);
    expect(conn.replies.at(-1)!.text).toContain("还在开发中");
  });

  it("health check flags missing permissions and a republished app version", async () => {
    health = { missing: [], missingScopes: [], version: "1.0.6", versionCount: 3, name: null };
    const { rt } = await setup(bot({ ownerPlatformId: "ou_me" }));
    await settle();
    expect(rt.status.health?.ok).toBe(true);
    expect((await store.bots())[0]!.appVersion).toBe("1.0.6");

    health = { missing: ["接收单聊消息", "以应用身份发消息"], missingScopes: ["im:message.p2p_msg:readonly", "im:message:send_as_bot"], version: "1.0.8", versionCount: 5, name: null };
    await rt.checkHealth({ appId: "cli_x", appSecret: "s" });
    expect(rt.status.state).toBe("connected");
    expect(rt.status.health?.ok).toBe(false);
    expect(rt.status.health?.missing).toEqual(["接收单聊消息", "以应用身份发消息"]);
    expect(rt.status.health?.fixUrl).toContain("cli_x/auth?q=im%3Amessage.p2p_msg%3Areadonly%2Cim%3Amessage%3Asend_as_bot");
    expect(rt.status.health?.versionChanged).toMatchObject({ from: "1.0.6", to: "1.0.8" });
    expect((await store.bots())[0]!.appVersion).toBe("1.0.8");
    await rt.stop();
  });

  it("opens the bot's own Buddy chat as a separate agent and reuses it", async () => {
    const { rt, conn, created } = await setup(bot({ ownerPlatformId: "ou_me", route: { mode: "fixed", cwd: "/tmp", provider: "claude/claude-opus-5-5" } }));
    const first = await rt.buddyChat();
    expect(await rt.buddyChat()).toBe(first);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ cwd: "/tmp", labels: { "ai-bot/bot": "b1", "ai-bot/chat": "buddy" } });
    expect(created[0]!.systemPrompt).toContain("研发助手");

    // Platform messages keep their own agent even on a fixed-route bot.
    conn.hooks.onMessage(msg("m1", "你好"));
    await settle();
    expect(created).toHaveLength(2);
    expect(created[1]!.labels!["ai-bot/chat"]).toBe("__fixed__");
    const buddy = (await store.mappings("b1")).find((m) => m.chatKey === "buddy");
    expect(buddy).toMatchObject({ chatName: "Buddy 会话", agentId: first, count: 0 });
    await rt.stop();
  });

  it("names a Feishu bot after its platform app, on connect and when the app is renamed", async () => {
    health = { missing: [], missingScopes: [], version: "1.0.6", versionCount: 3, name: null };
    const { rt } = await setup(bot({ ownerPlatformId: "ou_me", name: "随便起的名字" }));
    await settle();
    expect(rt.bot.name).toBe("测试机器人");
    expect((await store.bots())[0]!.name).toBe("测试机器人");

    health = { ...health, name: "会议助手" };
    await rt.checkHealth({ appId: "cli_x", appSecret: "s" });
    expect((await store.bots())[0]!.name).toBe("会议助手");
    await rt.stop();
  });
});
