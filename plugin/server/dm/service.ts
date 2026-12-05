import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { Bot } from "../../shared/model";
import { DEFAULT_DM_SETTINGS, type DmAccountView, type DmSent, type DmSettings } from "../../shared/dm";
import type { QrMatrix } from "../../shared/rpc";
import { describeError } from "../channels/types";
import { turnSender } from "./senders";
import { qrMatrix } from "../scan";
import type { Store } from "../store";
import {
  type AppCreds,
  type Contact,
  DM_SCOPES,
  FeishuError,
  type UserToken,
  beginDeviceAuth,
  pollDeviceAuth,
  refreshUserToken,
  searchUsers,
  sendAsBot,
  sendAsUser,
  uploadForMessage,
  whoAmI,
} from "./feishu-user";

interface Account {
  id: string;
  owner: string;
  botId: string;
  openId: string;
  name: string;
  scope: string;
  refreshExpiresAt: number;
  createdAt: string;
}

interface Draft {
  id: string;
  accountId: string;
  agentId: string;
  to: { openId: string; name: string }[];
  text: string;
  files: { path: string; name: string; size: number }[];
  createdAt: number;
}

interface AuthSession {
  id: string;
  botId: string;
  owner: string;
  deviceCode: string;
  interval: number;
  nextPollAt: number;
  expiresAt: number;
  state: "pending" | "done" | "expired" | "denied" | "error";
  name: string | null;
  error: string | null;
}

const MAX_FILE = 30 * 1024 * 1024;
const DRAFT_TTL = 10 * 60_000;

/** Paths that must never leave the machine through a direct message. */
export function blockedPath(p: string): string | null {
  const home = os.homedir();
  const rel = p.startsWith(home) ? p.slice(home.length) : p;
  const rules: [RegExp, string][] = [
    [/^\/\.ssh(\/|$)/, "SSH 密钥目录"],
    [/^\/\.paseo(\/|$)/, "Paseo 配置和凭据"],
    [/^\/\.lark-cli(\/|$)/, "飞书凭据"],
    [/^\/\.aws(\/|$)|^\/\.config\/gcloud(\/|$)|^\/\.kube(\/|$)|^\/\.docker\/config\.json$/, "云服务凭据"],
    [/(^|\/)\.env(\.[^/]*)?$/, ".env 环境变量文件"],
    [/(^|\/)(id_rsa|id_ed25519|id_ecdsa)[^/]*$|\.pem$|\.p12$|\.key$/, "私钥文件"],
    [/(^|\/)\.npmrc$|(^|\/)\.netrc$|(^|\/)\.git-credentials$/, "凭据文件"],
  ];
  for (const [re, label] of rules) if (re.test(rel) || re.test(p)) return label;
  return null;
}

export function resolveIn(cwd: string, p: string): string {
  if (p.startsWith("~")) return path.join(os.homedir(), p.slice(1));
  return path.resolve(cwd, p);
}

export class DmService {
  private auth = new Map<string, AuthSession>();
  private drafts = new Map<string, Draft>();
  private sentTimes = new Map<string, number[]>();
  private paseo: () => PaseoApi | null;

  constructor(
    private readonly store: Store,
    private readonly bots: () => Promise<Bot[]>,
    paseo: () => PaseoApi | null,
  ) {
    this.paseo = paseo;
  }

  // Storage -----------------------------------------------------------------

  private async accounts(): Promise<Account[]> {
    return this.store.readJson<Account[]>("dm-accounts.json", []);
  }

  private async saveAccounts(list: Account[]) {
    await this.store.writeJson("dm-accounts.json", list);
  }

  async settings(): Promise<DmSettings> {
    return { ...DEFAULT_DM_SETTINGS, ...(await this.store.readJson<Partial<DmSettings>>("dm-settings.json", {})) };
  }

  private async saveSettings(s: DmSettings) {
    await this.store.writeJson("dm-settings.json", s);
  }

  async sent(): Promise<DmSent[]> {
    return (await this.store.readJson<DmSent[]>("dm-sent.json", [])).slice(-300).reverse();
  }

  private async recordSent(entry: DmSent) {
    const list = await this.store.readJson<DmSent[]>("dm-sent.json", []);
    list.push(entry);
    await this.store.writeJson("dm-sent.json", list.slice(-1000));
  }

  private async appFor(botId: string): Promise<AppCreds> {
    const bot = (await this.bots()).find((b) => b.id === botId);
    if (!bot || bot.channel !== "feishu") throw new Error("用于授权的飞书机器人不存在了，请重新扫码授权");
    const s = await this.store.secrets(botId);
    if (!s?.appId || !s.appSecret) throw new Error("飞书机器人的凭据缺失");
    return { appId: s.appId, appSecret: s.appSecret, domain: bot.domain ?? "feishu" };
  }

  private async token(account: Account): Promise<{ app: AppCreds; accessToken: string }> {
    const app = await this.appFor(account.botId);
    const raw = await this.store.secrets(`dm:${account.id}`);
    if (!raw?.token) throw new Error("私信账号还没有授权，请在 ai-bot → 私信 → 私信账号里扫码授权");
    let token = JSON.parse(raw.token) as UserToken;
    if (Date.now() > token.accessExpiresAt - 5 * 60_000) {
      const next = await refreshUserToken(app, token);
      if (!next) throw new Error("私信授权已过期，请在 ai-bot → 私信 → 私信账号里重新扫码授权");
      token = next;
      await this.store.saveSecrets(`dm:${account.id}`, { token: JSON.stringify(token) });
      await this.saveAccounts((await this.accounts()).map((a) => (a.id === account.id ? { ...a, refreshExpiresAt: token.refreshExpiresAt } : a)));
    }
    return { app, accessToken: token.accessToken };
  }

  // Views & settings --------------------------------------------------------

  async state() {
    const bots = await this.bots();
    const accounts: DmAccountView[] = (await this.accounts()).map((a) => ({
      linkedBots: bots.filter((b) => b.channel === "feishu" && b.ownerPlatformId === a.openId).map((b) => b.name),
      id: a.id,
      owner: a.owner,
      botId: a.botId,
      botName: bots.find((b) => b.id === a.botId)?.name ?? "（已删除）",
      openId: a.openId,
      name: a.name,
      scope: a.scope,
      refreshExpiresAt: new Date(a.refreshExpiresAt).toISOString(),
      status: Date.now() < a.refreshExpiresAt ? "ok" : "expired",
      createdAt: a.createdAt,
    }));
    return {
      accounts,
      settings: await this.settings(),
      sent: await this.sent(),
      feishuBots: bots.filter((b) => b.channel === "feishu").map((b) => ({ id: b.id, name: b.name, owner: b.owner })),
    };
  }

  async updateSettings(patch: Partial<Pick<DmSettings, "autoWorkspaces" | "confirm" | "signature" | "perPersonPerHour">>) {
    const s = await this.settings();
    const autoWorkspaces = patch.autoWorkspaces?.map((w) => ({ ...w, path: resolveIn(os.homedir(), w.path.trim()) }));
    await this.saveSettings({ ...s, ...patch, ...(autoWorkspaces ? { autoWorkspaces } : {}) });
    return { ok: true as const };
  }

  async removeAccount(id: string) {
    await this.saveAccounts((await this.accounts()).filter((a) => a.id !== id));
    await this.store.saveSecrets(`dm:${id}`, null);
    const s = await this.settings();
    await this.saveSettings({ ...s, enabledAgents: s.enabledAgents.filter((e) => e.accountId !== id), autoWorkspaces: s.autoWorkspaces.filter((w) => w.accountId !== id) });
    return { ok: true as const };
  }

  // Authorization (device flow) ---------------------------------------------

  async authBegin(botId: string, owner: string): Promise<{ sessionId: string; url: string; qr: QrMatrix; expiresAt: string; scope: string }> {
    const app = await this.appFor(botId);
    const begin = await beginDeviceAuth(app);
    const s: AuthSession = {
      id: randomUUID(),
      botId,
      owner,
      deviceCode: begin.deviceCode,
      interval: begin.interval,
      nextPollAt: Date.now() + begin.interval * 1000,
      expiresAt: Date.now() + begin.expiresIn * 1000,
      state: "pending",
      name: null,
      error: null,
    };
    this.auth.set(s.id, s);
    return { sessionId: s.id, url: begin.url, qr: qrMatrix(begin.url), expiresAt: new Date(s.expiresAt).toISOString(), scope: DM_SCOPES.join(" ") };
  }

  async authPoll(id: string): Promise<{ state: AuthSession["state"]; name: string | null; error: string | null }> {
    const s = this.auth.get(id);
    if (!s) return { state: "expired", name: null, error: null };
    if (s.state !== "pending" || Date.now() < s.nextPollAt) return { state: s.state, name: s.name, error: s.error };
    if (Date.now() > s.expiresAt) {
      s.state = "expired";
      return { state: s.state, name: null, error: null };
    }
    s.nextPollAt = Date.now() + s.interval * 1000;
    try {
      const app = await this.appFor(s.botId);
      const r = await pollDeviceAuth(app, s.deviceCode);
      if (r.state === "slow_down") s.interval += 5;
      else if (r.state === "denied" || r.state === "expired") s.state = r.state;
      else if (r.state === "error") {
        s.state = "error";
        s.error = r.error;
      } else if (r.state === "done") {
        const me = await whoAmI(app, r.token.accessToken);
        const accounts = await this.accounts();
        const existing = accounts.find((a) => a.openId === me.openId && a.botId === s.botId);
        const account: Account = {
          id: existing?.id ?? randomUUID(),
          owner: s.owner,
          botId: s.botId,
          openId: me.openId,
          name: me.name,
          scope: r.token.scope,
          refreshExpiresAt: r.token.refreshExpiresAt,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
        };
        await this.store.saveSecrets(`dm:${account.id}`, { token: JSON.stringify(r.token) });
        await this.saveAccounts([...accounts.filter((a) => a.id !== account.id), account]);
        s.state = "done";
        s.name = me.name;
      }
    } catch (error) {
      s.error = describeError(error);
    }
    return { state: s.state, name: s.name, error: s.error };
  }

  // Which sessions get the tools ----------------------------------------------

  /** Returns the account a session may send as, or null when 私信 is off for it. */
  async accountForAgent(agent: { agentId: string; cwd: string; labels: Readonly<Record<string, string>> }): Promise<Account | null> {
    const accounts = await this.accounts();
    if (accounts.length === 0) return null;
    const s = await this.settings();
    const byId = (id: string) => accounts.find((a) => a.id === id) ?? null;
    const enabled = s.enabledAgents.find((e) => e.agentId === agent.agentId);
    if (enabled) return byId(enabled.accountId);
    const auto = s.autoWorkspaces.find((w) => agent.cwd === w.path || agent.cwd.startsWith(w.path + path.sep));
    if (auto) return byId(auto.accountId);
    const botId = agent.labels["ai-bot/bot"];
    if (botId) {
      const bot = (await this.bots()).find((b) => b.id === botId);
      // A bot and a 私信 account are linked when they belong to the same Feishu account (open_id), never by name:
      // this computer holds many people's accounts.
      if (bot?.channel === "feishu" && bot.ownerPlatformId) return accounts.find((a) => a.openId === bot.ownerPlatformId) ?? null;
    }
    return null;
  }

  /**
   * One computer can hold several people's accounts. A session is bound to exactly one; when more than
   * one exists the caller must say whose (account id, or the person's name after /dm 开启).
   */
  async setAgent(agentId: string, enabled: boolean, accountId?: string, who?: string): Promise<{ ok: boolean; message: string }> {
    const s = await this.settings();
    const accounts = await this.accounts();
    if (enabled) {
      if (accounts.length === 0) return { ok: false, message: "还没有私信账号。先在 ai-bot → 私信 → 私信账号里扫码授权你的飞书账号。" };
      const name = who?.trim();
      const account = accountId
        ? accounts.find((a) => a.id === accountId)
        : name
          ? accounts.find((a) => a.name === name || a.owner === name)
          : accounts.length === 1
            ? accounts[0]
            : undefined;
      if (!account) {
        const names = accounts.map((a) => a.name).join("、");
        return { ok: false, message: name ? `没有「${name}」的私信账号。已授权的有：${names}。` : `这台电脑上有多个私信账号（${names}），请说明用谁的：/dm 开启 姓名` };
      }
      const snap = await this.paseo()?.agents.ref(agentId).refresh().catch(() => null);
      const entry = { agentId, title: snap?.agent.title ?? agentId.slice(0, 8), cwd: snap?.agent.cwd ?? "", accountId: account.id, enabledAt: new Date().toISOString() };
      await this.saveSettings({ ...s, enabledAgents: [...s.enabledAgents.filter((e) => e.agentId !== agentId), entry] });
      await this.reopen(agentId);
      const message = `已在这个会话开启私信（以 ${account.name} 的飞书身份）。现在可以说"把 xx 文件发给 xxx"，发送前会先给你看草稿。`;
      await this.notice(agentId, message);
      return { ok: true, message };
    }
    await this.saveSettings({ ...s, enabledAgents: s.enabledAgents.filter((e) => e.agentId !== agentId) });
    await this.reopen(agentId);
    await this.notice(agentId, "已在这个会话关闭私信。");
    return { ok: true, message: "已在这个会话关闭私信。" };
  }

  /** A short plugin row in the session timeline so the /dm command shows its result. */
  private async notice(agentId: string, text: string) {
    await this.paseo()
      ?.agents.ref(agentId)
      .timeline.append({ type: "plugin", id: `dm-notice-${Date.now()}`, kind: "ai-bot-dm-notice", version: 1, data: { text } })
      .catch((e: unknown) => console.error("[ai-bot] dm notice failed", describeError(e)));
  }

  /** Reopens a session so its tool list is rebuilt, without cutting off a running turn. */
  private async reopen(agentId: string) {
    const paseo = this.paseo();
    if (!paseo) return;
    const ref = paseo.agents.ref(agentId);
    void (async () => {
      const snap = await ref.refresh().catch(() => null);
      if (snap?.agent.status === "running") await ref.waitForFinish(30 * 60_000).catch(() => null);
      await ref.reload().catch((e) => console.error("[ai-bot] dm reopen failed", describeError(e)));
    })();
  }

  // Tools ---------------------------------------------------------------------

  private async findContacts(account: Account, query: string): Promise<Contact[]> {
    const { app, accessToken } = await this.token(account);
    return searchUsers(app, accessToken, query);
  }

  async prepare(account: Account, agentId: string, cwd: string, input: { to: string[]; text?: string; files?: string[] }) {
    const to: Draft["to"] = [];
    const problems: string[] = [];
    for (const raw of input.to) {
      const who = raw.trim();
      if (/^ou_[A-Za-z0-9]+$/.test(who)) {
        to.push({ openId: who, name: who });
        continue;
      }
      const found = await this.findContacts(account, who);
      const exact = found.filter((c) => c.name === who);
      const pick = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : null;
      if (pick) to.push({ openId: pick.openId, name: pick.name });
      else if (found.length === 0) problems.push(`找不到「${who}」`);
      else problems.push(`「${who}」有 ${found.length} 个候选：${found.map((c) => `${c.name}（${c.openId}）`).join("、")}，请让用户选一个后用 open_id 重新调用`);
    }
    const files: Draft["files"] = [];
    for (const f of input.files ?? []) {
      const full = resolveIn(cwd, f);
      const blocked = blockedPath(full);
      if (blocked) {
        problems.push(`「${f}」是${blocked}，不允许发送`);
        continue;
      }
      const stat = await fs.stat(full).catch(() => null);
      if (!stat) problems.push(`文件不存在：${full}`);
      else if (stat.isDirectory()) problems.push(`「${f}」是文件夹，请先打包成 zip`);
      else if (stat.size > MAX_FILE) problems.push(`「${f}」超过 30 MB`);
      else files.push({ path: full, name: path.basename(full), size: stat.size });
    }
    if (!input.text?.trim() && files.length === 0) problems.push("没有要发送的内容");
    if (problems.length || to.length === 0) return { ok: false as const, problems: problems.length ? problems : ["没有收件人"] };
    const settings = await this.settings();
    const text = input.text?.trim() ? input.text.trim() + (settings.signature ? `\n${settings.signature}` : "") : "";
    const draft: Draft = { id: randomUUID().slice(0, 8), accountId: account.id, agentId, to, text, files, createdAt: Date.now() };
    this.drafts.set(draft.id, draft);
    return { ok: true as const, draft };
  }

  async send(account: Account, agentId: string, draftId: string, source: string) {
    const draft = this.drafts.get(draftId);
    if (!draft || draft.agentId !== agentId || draft.accountId !== account.id) throw new Error("草稿不存在，请重新生成");
    if (Date.now() - draft.createdAt > DRAFT_TTL) {
      this.drafts.delete(draftId);
      throw new Error("草稿已过期（10 分钟），请重新生成并让用户确认");
    }
    const settings = await this.settings();
    const { app, accessToken } = await this.token(account);
    const uploads = [];
    for (const f of draft.files) uploads.push(await uploadForMessage(app, f.path));
    const results: DmSent["to"] = [];
    let asBot = false;
    for (const person of draft.to) {
      const hour = (this.sentTimes.get(person.openId) ?? []).filter((t) => Date.now() - t < 3600_000);
      if (hour.length >= settings.perPersonPerHour) {
        results.push({ id: person.openId, name: person.name, ok: false, error: `一小时内已给 ${person.name} 发了 ${hour.length} 次，超过上限` });
        continue;
      }
      try {
        const parts: { msgType: string; content: string }[] = [
          ...(draft.text ? [{ msgType: "text", content: JSON.stringify({ text: draft.text }) }] : []),
          ...uploads,
        ];
        for (const p of parts) {
          try {
            await sendAsUser(app, accessToken, person.openId, p.msgType, p.content);
          } catch (error) {
            // The tenant may not allow sending as a user; fall back to the bot, signed with whose behalf.
            if (!(error instanceof FeishuError) || !error.isPermission) throw error;
            asBot = true;
            const content = p.msgType === "text" ? JSON.stringify({ text: `${draft.text}\n（由机器人代 ${account.name} 发送）` }) : p.content;
            await sendAsBot(app, person.openId, p.msgType, content);
          }
        }
        hour.push(Date.now());
        this.sentTimes.set(person.openId, hour);
        results.push({ id: person.openId, name: person.name, ok: true, error: null });
      } catch (error) {
        results.push({ id: person.openId, name: person.name, ok: false, error: describeError(error) });
      }
    }
    this.drafts.delete(draftId);
    await this.recordSent({
      id: randomUUID(),
      at: new Date().toISOString(),
      accountId: account.id,
      asBot,
      to: results,
      text: draft.text,
      files: draft.files.map((f) => ({ name: f.name, size: f.size })),
      source,
    });
    return { results, asBot };
  }

  /**
   * Tools for one session, bound to the account that session may send as. For a bot's agent
   * (`viaBot`), each send is allowed only while the account owner themself is the one talking.
   */
  tools(account: Account, viaBot = false): AgentToolDefinition[] {
    const who = `${account.name} 本人的飞书身份`;
    const guard = (agentId: string): string | null => {
      if (!viaBot) return null;
      const sender = turnSender(agentId);
      if (sender?.senderId === account.openId) return null;
      return `只有 ${account.name} 本人能让机器人以他的身份发私信${sender ? `（当前发消息的是 ${sender.senderName || sender.senderId}）` : ""}。`;
    };
    return [
      defineAgentTool({
        name: "dm_find_contact",
        title: "私信：找人",
        description: `私信工具（ai-bot）：在飞书通讯录里按姓名搜索同事，返回候选（姓名、open_id）。用于确认私信收件人；重名时把候选列给用户选。`,
        input: z.object({ name: z.string().describe("姓名或关键词") }),
        execute: async ({ name }) => {
          const found = await this.findContacts(account, name);
          if (found.length === 0) return { text: `没有找到「${name}」` };
          return { text: found.map((c, i) => `${i + 1}. ${c.name}（open_id: ${c.openId}）`).join("\n"), structuredContent: { contacts: found } };
        },
      }),
      defineAgentTool({
        name: "dm_prepare",
        title: "私信：生成草稿",
        description: `用户要求"私信 / 发消息 / 发文件给某人"时，用这个工具（不要用其他协作或消息通道）。为这类请求生成一份私信草稿（不发送）。私信会以【${who}】发出。返回草稿编号和预览：把预览原样给用户看（以谁的身份、发给谁、正文、附件），等用户明确回复「确认」后再调用 dm_send。文件路径相对当前工作目录。`,
        input: z.object({
          to: z.array(z.string()).min(1).describe("收件人姓名或 open_id（ou_ 开头），可多个"),
          text: z.string().optional().describe("消息正文"),
          files: z.array(z.string()).optional().describe("要发送的文件路径"),
        }),
        execute: async (input, ctx) => {
          const denied = guard(ctx.agent.id);
          if (denied) return { isError: true, text: denied };
          const r = await this.prepare(account, ctx.agent.id, ctx.agent.cwd, input);
          if (!r.ok) return { isError: true, text: `草稿没有生成：\n- ${r.problems.join("\n- ")}` };
          const d = r.draft;
          const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
          const preview = [
            `草稿 ${d.id}：准备以【${who}】发送给 ${d.to.map((t) => t.name).join("、")}`,
            ...d.files.map((f) => `📎 ${f.name}（${kb(f.size)}）`),
            d.text ? `"${d.text}"` : "",
            `请用户回复「确认」后调用 dm_send(draft_id="${d.id}")。10 分钟内有效。`,
          ].filter(Boolean);
          return { text: preview.join("\n"), structuredContent: { draftId: d.id } };
        },
      }),
      defineAgentTool({
        name: "dm_send",
        title: "私信：确认发送",
        description: "发送一份已经给用户看过、并且用户明确回复了「确认」的私信草稿。没有用户确认不要调用。",
        input: z.object({ draft_id: z.string() }),
        execute: async ({ draft_id }, ctx) => {
          const denied = guard(ctx.agent.id);
          if (denied) return { isError: true, text: denied };
          const { results, asBot } = await this.send(account, ctx.agent.id, draft_id, `会话 ${ctx.agent.title ?? ctx.agent.id.slice(0, 8)}`);
          const lines = results.map((r) => (r.ok ? `已发送给 ${r.name} ✓` : `发给 ${r.name} 失败：${r.error}`));
          if (asBot) lines.push("注意：企业不允许以用户身份发消息，这次由机器人代发并已署名。");
          return { text: lines.join("\n"), isError: results.every((r) => !r.ok) };
        },
      }),
    ];
  }
}
