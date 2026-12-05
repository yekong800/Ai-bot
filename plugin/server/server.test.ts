import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultAccess, roleFromTemplate, type Bot } from "../shared/model";
import { extractText, splitForCard } from "./channels/feishu";
import type { InboundMessage } from "./channels/types";
import { stripMention } from "./channels/wecom";
import { Dedupe, RateLimiter, chatKeyOf, checkAccess, parseCommand } from "./policy";
import { helpText, promptFor, systemPrompt } from "./prompt";
import { qrMatrix } from "./scan";
import { Store } from "./store";

function bot(patch: Partial<Bot> = {}): Bot {
  return {
    id: "b1",
    name: "研发助手",
    owner: "夜空",
    ownerPlatformId: "ou_owner",
    channel: "feishu",
    enabled: true,
    role: roleFromTemplate("dev"),
    route: { mode: "fixed", cwd: "/tmp", provider: "claude/opus" },
    access: defaultAccess("owner"),
    credHint: "••••1234",
    createdAt: "",
    updatedAt: "",
    ...patch,
  };
}

function msg(patch: Partial<InboundMessage> = {}): InboundMessage {
  return { id: "m1", chatId: "oc_1", chatType: "p2p", chatName: "私聊", senderId: "ou_owner", senderName: "夜空", text: "hi", mentioned: true, ...patch };
}

describe("access", () => {
  it("owner-only allows the claimed owner and nobody else", () => {
    expect(checkAccess(bot(), msg()).allowed).toBe(true);
    expect(checkAccess(bot(), msg({ senderId: "ou_other" })).allowed).toBe(false);
    expect(checkAccess(bot({ ownerPlatformId: undefined }), msg()).allowed).toBe(false);
  });
  it("people and chats lists", () => {
    const people = bot({ access: { ...defaultAccess("people"), people: [{ id: "ou_a", name: "A" }] } });
    expect(checkAccess(people, msg({ senderId: "ou_a" })).allowed).toBe(true);
    expect(checkAccess(people, msg({ senderId: "ou_b" })).allowed).toBe(false);
    const chats = bot({ access: { ...defaultAccess("chats"), chats: [{ id: "oc_g", name: "群" }] } });
    expect(checkAccess(chats, msg({ senderId: "ou_b", chatType: "group", chatId: "oc_g" })).allowed).toBe(true);
    expect(checkAccess(chats, msg({ senderId: "ou_b", chatType: "p2p" })).allowed).toBe(false);
    expect(checkAccess(bot({ access: defaultAccess("everyone") }), msg({ senderId: "x" })).allowed).toBe(true);
  });
});

describe("commands and limits", () => {
  it("parses commands and claim codes", () => {
    expect(parseCommand("/help")).toEqual({ kind: "help" });
    expect(parseCommand("/NEW please")).toEqual({ kind: "new" });
    expect(parseCommand("认领 123456")).toEqual({ kind: "claim", code: "123456" });
    expect(parseCommand("认领 12345")).toBeNull();
    expect(parseCommand("help me")).toBeNull();
  });
  it("rate limits per minute", () => {
    const r = new RateLimiter();
    expect(r.allow("k", 2, 0)).toBe(true);
    expect(r.allow("k", 2, 1)).toBe(true);
    expect(r.allow("k", 2, 2)).toBe(false);
    expect(r.allow("k", 2, 61_000)).toBe(true);
  });
  it("dedupes message ids", () => {
    const d = new Dedupe(2);
    expect(d.firstTime("a")).toBe(true);
    expect(d.firstTime("a")).toBe(false);
  });
  it("chat keys separate direct chats per sender", () => {
    expect(chatKeyOf(msg())).toBe("u:ou_owner");
    expect(chatKeyOf(msg({ chatType: "group" }))).toBe("g:oc_1");
  });
});

describe("feishu text", () => {
  it("replaces mentions and drops the bot's own", () => {
    const mentions = [
      { key: "@_user_1", name: "Bot", id: { open_id: "ou_bot" } },
      { key: "@_user_2", name: "张三", id: { open_id: "ou_w" } },
    ];
    expect(extractText("text", JSON.stringify({ text: "@_user_1 问一下 @_user_2 的接口" }), mentions, "ou_bot")).toBe("问一下 @张三 的接口");
  });
  it("reads rich text", () => {
    const post = { title: "标题", content: [[{ tag: "text", text: "第一行" }], [{ tag: "text", text: "第二行" }]] };
    expect(extractText("post", JSON.stringify({ zh_cn: post }), [], null)).toBe("标题 第一行 第二行");
  });
  it("splits long cards", () => {
    const parts = splitForCard("a".repeat(20), 8);
    expect(parts.join("")).toBe("a".repeat(20));
    expect(parts.every((p) => p.length <= 8)).toBe(true);
  });
  it("strips wecom mention", () => {
    expect(stripMention("@研发助手 跑测试")).toBe("跑测试");
  });
});

describe("prompts", () => {
  it("system prompt follows the role, not a fixed purpose", () => {
    const docs = systemPrompt(bot({ role: roleFromTemplate("docs") }));
    expect(docs).toContain("只根据当前工作区里的文档回答");
    expect(docs).toContain("不要修改");
    const dev = systemPrompt(bot());
    expect(dev).not.toContain("不要修改、创建或删除任何文件");
    expect(dev).not.toContain("会议");
  });
  it("help lists pending capabilities separately", () => {
    const text = helpText(bot({ role: { ...roleFromTemplate("meeting") } }));
    expect(text).toContain("即将支持：日程会议");
  });
  it("prompt carries the source", () => {
    expect(promptFor(msg({ chatType: "group", chatName: "项目群", text: "x" }))).toBe("[来自 夜空 · 群「项目群」]\nx");
  });
});

describe("qr and store", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  it("qr matrix is square", () => {
    const qr = qrMatrix("https://example.com/x");
    expect(qr.cells.length).toBe(qr.size * qr.size);
  });
  it("secrets file is owner-only and separate from bots", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ai-bot-"));
    const store = new Store(dir);
    await store.saveBots([bot()]);
    await store.saveSecrets("b1", { appId: "cli_x", appSecret: "s" });
    expect((await stat(path.join(dir, "secrets.json"))).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(await store.bots())).not.toContain("appSecret");
    expect(await store.secrets("b1")).toEqual({ appId: "cli_x", appSecret: "s" });
    await store.putLog("b1", { id: "l1", at: new Date().toISOString(), chatId: "c", chatName: "c", chatType: "p2p", senderId: "s", senderName: "", text: "t", agentId: null, status: "pending", ms: null, steps: [], error: null });
    await store.putLog("b1", { ...(await store.logs("b1"))[0]!, status: "replied" });
    expect((await store.logs("b1")).map((l) => l.status)).toEqual(["replied"]);
  });
});
