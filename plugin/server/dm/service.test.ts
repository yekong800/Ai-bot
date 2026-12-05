import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultAccess, roleFromTemplate, type Bot } from "../../shared/model";
import { Store } from "../store";
import { setTurnSender } from "./senders";
import { DmService, blockedPath, resolveIn } from "./service";

const home = os.homedir();

describe("blockedPath", () => {
  it("refuses key and credential files", () => {
    expect(blockedPath(`${home}/.ssh/id_ed25519`)).toBe("SSH 密钥目录");
    expect(blockedPath(`${home}/.paseo/plugin-data/ai-bot-v2/secrets.json`)).toBe("Paseo 配置和凭据");
    expect(blockedPath(`${home}/.lark-cli/config.json`)).toBe("飞书凭据");
    expect(blockedPath("/repo/.env")).toBe(".env 环境变量文件");
    expect(blockedPath("/repo/.env.local")).toBe(".env 环境变量文件");
    expect(blockedPath("/repo/certs/server.pem")).toBe("私钥文件");
  });
  it("allows ordinary documents", () => {
    expect(blockedPath("/repo/docs/PRD.md")).toBeNull();
    expect(blockedPath(`${home}/Downloads/报价单.xlsx`)).toBeNull();
    expect(blockedPath("/repo/environment.md")).toBeNull();
  });
  it("resolves paths against the session directory", () => {
    expect(resolveIn("/repo", "docs/PRD.md")).toBe("/repo/docs/PRD.md");
    expect(resolveIn("/repo", "~/a.txt")).toBe(path.join(home, "a.txt"));
  });
});

describe("DmService", () => {
  let dir = "";
  let store: Store;
  let work = "";
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ai-bot-dm-"));
    work = path.join(dir, "work");
    await mkdir(path.join(work, "docs"), { recursive: true });
    await writeFile(path.join(work, "docs", "PRD.md"), "# PRD");
    await writeFile(path.join(work, ".env"), "SECRET=1");
    store = new Store(path.join(dir, "data"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const bot: Bot = {
    id: "b1",
    name: "研发助手",
    owner: "夜空",
    channel: "feishu",
    enabled: true,
    ownerPlatformId: "ou_me",
    role: { ...roleFromTemplate("dev"), capabilities: ["chat"] },
    route: { mode: "fixed", cwd: "/tmp", provider: "claude/x" },
    access: defaultAccess("owner"),
    credHint: "",
    createdAt: "",
    updatedAt: "",
  };
  const account = { id: "a1", owner: "夜空", botId: "b1", openId: "ou_me", name: "夜空", scope: "", refreshExpiresAt: Date.now() + 1e9, createdAt: "" };

  it("drafts with open_ids and files, and rejects secrets, folders and missing files", async () => {
    const dm = new DmService(store, async () => [bot], () => null);
    const ok = await dm.prepare(account, "agent-1", work, { to: ["ou_wang"], text: "请看", files: ["docs/PRD.md"] });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.draft.files[0]!.name).toBe("PRD.md");
      expect(ok.draft.text).toBe("请看");
    }
    const bad = await dm.prepare(account, "agent-1", work, { to: ["ou_wang"], files: [".env", "docs", "nope.txt"] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems.join("\n")).toContain(".env 环境变量文件");
      expect(bad.problems.join("\n")).toContain("文件夹");
      expect(bad.problems.join("\n")).toContain("文件不存在");
    }
  });

  it("only sessions that turned 私信 on, auto workspaces, or the owner's own bot get an account", async () => {
    await store.writeJson("dm-accounts.json", [account]);
    const dm = new DmService(store, async () => [bot], () => null);
    expect(await dm.accountForAgent({ agentId: "x", cwd: "/elsewhere", labels: {} })).toBeNull();
    await store.writeJson("dm-settings.json", { enabledAgents: [{ agentId: "x", title: "t", cwd: "", accountId: "a1", enabledAt: "" }], autoWorkspaces: [{ path: work, accountId: "a1" }] });
    expect((await dm.accountForAgent({ agentId: "x", cwd: "/elsewhere", labels: {} }))?.id).toBe("a1");
    expect((await dm.accountForAgent({ agentId: "y", cwd: path.join(work, "docs"), labels: {} }))?.id).toBe("a1");
    expect(await dm.accountForAgent({ agentId: "y", cwd: work + "-other", labels: {} })).toBeNull();
    expect((await dm.accountForAgent({ agentId: "z", cwd: "/", labels: { "ai-bot/bot": "b1" } }))?.id).toBe("a1");
    // Someone else's bot on the same computer is not linked, whatever its name or capabilities.
    const other = new DmService(store, async () => [{ ...bot, ownerPlatformId: "ou_other", owner: "夜空", role: { ...bot.role, capabilities: ["chat", "sendAsMe"] } }], () => null);
    expect(await other.accountForAgent({ agentId: "z", cwd: "/", labels: { "ai-bot/bot": "b1" } })).toBeNull();
  });

  it("asks whose account when several are authorized", async () => {
    await store.writeJson("dm-accounts.json", [account, { ...account, id: "a2", openId: "ou_lf", name: "李四", owner: "李四" }]);
    const dm = new DmService(store, async () => [bot], () => null);
    const r = await dm.setAgent("agent-1", true);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("夜空、李四");
    const r2 = await dm.setAgent("agent-1", true, undefined, "李四");
    expect(r2.ok).toBe(true);
    expect((await dm.settings()).enabledAgents[0]!.accountId).toBe("a2");
  });

  it("refuses to send a draft from another session", async () => {
    const dm = new DmService(store, async () => [bot], () => null);
    const ok = await dm.prepare(account, "agent-1", work, { to: ["ou_wang"], text: "hi" });
    if (!ok.ok) throw new Error("draft failed");
    await expect(dm.send(account, "agent-2", ok.draft.id, "test")).rejects.toThrow("草稿不存在");
  });

  it("a bot's agent may only send while the account owner is the one talking", async () => {
    const dm = new DmService(store, async () => [bot], () => null);
    const prepare = dm.tools(account, true).find((t) => t.name === "dm_prepare")!;
    const ctx = { agent: { id: "bot-agent", cwd: work, title: null, workspaceId: null, parentAgentId: null, provider: "claude" }, paseo: null as never, signal: new AbortController().signal };
    setTurnSender("bot-agent", { senderId: "ou_someone_else", senderName: "张三" });
    const denied = await prepare.execute({ to: ["ou_wang"], text: "hi" }, ctx);
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("只有 夜空 本人");
    setTurnSender("bot-agent", { senderId: "ou_me", senderName: "夜空" });
    const ok = await prepare.execute({ to: ["ou_wang"], text: "hi" }, ctx);
    expect(ok.isError).toBeFalsy();
    expect(ok.text).toContain("以【夜空 本人的飞书身份】发送给 ou_wang");
    setTurnSender("bot-agent", null);
  });

  it("the bot owner's own account is matched by Feishu identity, not by name", async () => {
    await store.writeJson("dm-accounts.json", [{ ...account, owner: "随便写的名字" }]);
    const dm = new DmService(store, async () => [{ ...bot, owner: "夜空的ai助手", ownerPlatformId: "ou_me", role: roleFromTemplate("general") }], () => null);
    expect((await dm.accountForAgent({ agentId: "z", cwd: "/", labels: { "ai-bot/bot": "b1" } }))?.id).toBe("a1");
  });
});
