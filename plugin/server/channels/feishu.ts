import type * as Lark from "@larksuiteoapi/node-sdk";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lark } from "../modules";

function debugApps(): string[] {
  try {
    const raw = JSON.parse(readFileSync(path.join(os.homedir(), ".paseo", "plugin-data", "ai-bot-v2", "debug.json"), "utf8")) as { feishuDebugApps?: string[] };
    return raw.feishuDebugApps ?? [];
  } catch {
    return [];
  }
}
import type { ChannelConnection, ChannelHooks, InboundMessage, ReplyHandle, TestResult } from "./types";
import { describeError } from "./types";

export interface FeishuCredentials {
  appId: string;
  appSecret: string;
  domain?: "feishu" | "lark";
}

function domainOf(creds: FeishuCredentials) {
  return creds.domain === "lark" ? lark().Domain.Lark : lark().Domain.Feishu;
}

function makeClient(creds: FeishuCredentials) {
  return new (lark().Client)({ appId: creds.appId, appSecret: creds.appSecret, domain: domainOf(creds), loggerLevel: lark().LoggerLevel.warn });
}

/** Card with one markdown block; `update_multi` lets us patch it in place as the answer arrives. */
export function markdownCard(text: string) {
  return JSON.stringify({ config: { wide_screen_mode: true, update_multi: true }, elements: [{ tag: "markdown", content: text || " " }] });
}

/** Turns a Feishu message body into plain text. Handles text and rich-text (post) messages. */
export function extractText(messageType: string, content: string, mentions: { key: string; name: string; id: { open_id?: string } }[], botOpenId: string | null): string {
  let text = "";
  try {
    const body = JSON.parse(content) as Record<string, unknown>;
    if (messageType === "text") text = String(body.text ?? "");
    else if (messageType === "post") {
      const post = (body.content ? body : (Object.values(body)[0] as Record<string, unknown> | undefined)) ?? {};
      const title = typeof post.title === "string" && post.title ? `${post.title}\n` : "";
      const lines = (post.content as { tag: string; text?: string; user_id?: string }[][] | undefined) ?? [];
      text = title + lines.map((line) => line.map((n) => (n.tag === "at" ? `@${n.user_id ?? ""}` : n.text ?? "")).join("")).join("\n");
    } else return "";
  } catch {
    return "";
  }
  for (const m of mentions) {
    const isBot = botOpenId !== null && m.id.open_id === botOpenId;
    text = text.split(m.key).join(isBot ? "" : `@${m.name}`);
  }
  return text.replace(/\s+/g, " ").trim();
}

export async function botInfo(creds: FeishuCredentials): Promise<{ name: string; openId: string }> {
  const client = makeClient(creds);
  const res = (await client.request({ method: "GET", url: "/open-apis/bot/v3/info" })) as { code?: number; msg?: string; bot?: { app_name?: string; open_id?: string } };
  if (res.code && res.code !== 0) throw new Error(`${res.msg ?? "获取机器人信息失败"}（${res.code}）`);
  if (!res.bot?.open_id) throw new Error("应用没有开启机器人能力：去开放平台「添加应用能力」里添加机器人，并发布版本");
  return { name: res.bot.app_name ?? "飞书机器人", openId: res.bot.open_id };
}

/** Verifies credentials, then opens the long connection once to confirm events can arrive. */
export async function testFeishu(creds: FeishuCredentials): Promise<TestResult> {
  let info: { name: string; openId: string };
  try {
    info = await botInfo(creds);
  } catch (error) {
    return { ok: false, platformName: null, error: friendlyError(describeError(error)), warning: null };
  }
  const result = await new Promise<{ ok: boolean; error: string | null }>((resolve) => {
    let settled = false;
    const finish = (value: { ok: boolean; error: string | null }) => {
      if (settled) return;
      settled = true;
      try {
        ws.close({ force: true });
      } catch {}
      resolve(value);
    };
    const ws = new (lark().WSClient)({
      appId: creds.appId,
      appSecret: creds.appSecret,
      domain: domainOf(creds),
      loggerLevel: lark().LoggerLevel.error,
      autoReconnect: false,
      onReady: () => finish({ ok: true, error: null }),
      onError: (err) => finish({ ok: false, error: friendlyError(err.message) }),
    });
    ws.start({ eventDispatcher: new (lark().EventDispatcher)({}) }).catch((err: unknown) => finish({ ok: false, error: friendlyError(describeError(err)) }));
    setTimeout(() => finish({ ok: false, error: "15 秒内没有建立长连接：确认「事件与回调」里选择了「使用长连接接收事件」并已发布版本" }), 15_000);
  });
  return {
    ok: result.ok,
    platformName: info.name,
    error: result.error,
    warning: result.ok ? "同一个飞书应用只能在一处建立长连接，否则消息会被随机分给另一处。请确认这个应用没有被其他程序使用。" : null,
  };
}

function friendlyError(message: string): string {
  if (/app secret invalid|invalid app_secret|10014|99991663|99991664/i.test(message)) return `App ID 或 App Secret 不对（${message}）`;
  if (/app_access_token|tenant_access_token/i.test(message) && /invalid/i.test(message)) return `凭据无效（${message}）`;
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(message)) return `网络不通（${message}）`;
  return message;
}

export class FeishuConnection implements ChannelConnection {
  private client: Lark.Client;
  private ws: Lark.WSClient | null = null;
  private bot: { name: string | null; id: string | null } = { name: null, id: null };
  private chatNames = new Map<string, string>();
  private userNames = new Map<string, string>();

  constructor(
    private readonly creds: FeishuCredentials,
    private readonly hooks: ChannelHooks,
  ) {
    this.client = makeClient(creds);
  }

  identity() {
    return this.bot;
  }

  async start(): Promise<void> {
    this.hooks.onState("connecting");
    try {
      const info = await botInfo(this.creds);
      this.bot = { name: info.name, id: info.openId };
    } catch (error) {
      this.hooks.onState("failed", friendlyError(describeError(error)));
      return;
    }
    const dispatcher = new (lark().EventDispatcher)({}).register({
      "im.message.receive_v1": (data) => {
        void this.handle(data).catch((error) => console.error("[ai-bot] feishu handle failed", describeError(error)));
      },
    });
    this.ws = new (lark().WSClient)({
      appId: this.creds.appId,
      appSecret: this.creds.appSecret,
      domain: domainOf(this.creds),
      // Troubleshooting: list App IDs in <data dir>/debug.json {"feishuDebugApps": [...]} to log every frame.
      loggerLevel: debugApps().includes(this.creds.appId) ? lark().LoggerLevel.debug : lark().LoggerLevel.warn,
      autoReconnect: true,
      onReady: () => this.hooks.onState("connected"),
      onReconnecting: () => this.hooks.onState("reconnecting"),
      onReconnected: () => this.hooks.onState("connected"),
      onError: (err) => this.hooks.onState("failed", friendlyError(err.message)),
    });
    await this.ws.start({ eventDispatcher: dispatcher });
  }

  async stop(): Promise<void> {
    try {
      this.ws?.close({ force: true });
    } catch {}
    this.ws = null;
  }

  private async handle(data: {
    sender: { sender_id?: { open_id?: string }; sender_type: string };
    message: { message_id: string; chat_id: string; chat_type: string; message_type: string; content: string; mentions?: { key: string; name: string; id: { open_id?: string } }[] };
  }): Promise<void> {
    // Diagnostic: one line per received event, no message content.
    console.log(`[ai-bot] feishu ${this.creds.appId.slice(-4)} recv ${data.message.chat_type}/${data.message.message_type} from ${data.sender.sender_type}`);
    if (data.sender.sender_type !== "user") return;
    const m = data.message;
    const mentions = m.mentions ?? [];
    const chatType = m.chat_type === "p2p" ? "p2p" : "group";
    const senderId = data.sender.sender_id?.open_id ?? "";
    const text = extractText(m.message_type, m.content, mentions, this.bot.id);
    const mentioned = chatType === "p2p" || (this.bot.id ? mentions.some((x) => x.id.open_id === this.bot.id) : mentions.length > 0);
    const message: InboundMessage = {
      id: m.message_id,
      chatId: m.chat_id,
      chatType,
      chatName: chatType === "group" ? await this.chatName(m.chat_id) : "",
      senderId,
      senderName: await this.userName(senderId),
      text: text || (m.message_type === "text" || m.message_type === "post" ? "" : `[${m.message_type}]`),
      mentioned,
    };
    if (chatType === "p2p") message.chatName = `私聊 · ${message.senderName || "用户"}`;
    this.hooks.onMessage(message);
  }

  private async chatName(chatId: string): Promise<string> {
    const cached = this.chatNames.get(chatId);
    if (cached) return cached;
    try {
      const res = await this.client.im.chat.get({ path: { chat_id: chatId } });
      const name = res.data?.name || "群聊";
      this.chatNames.set(chatId, name);
      return name;
    } catch {
      return "群聊";
    }
  }

  private async userName(openId: string): Promise<string> {
    if (!openId) return "";
    const cached = this.userNames.get(openId);
    if (cached !== undefined) return cached;
    try {
      const res = await this.client.contact.user.get({ path: { user_id: openId }, params: { user_id_type: "open_id" } });
      const name = res.data?.user?.name ?? "";
      this.userNames.set(openId, name);
      return name;
    } catch {
      // Reading names needs the contacts scope; without it we just show no name.
      this.userNames.set(openId, "");
      return "";
    }
  }

  async reply(message: InboundMessage, placeholder: string): Promise<ReplyHandle> {
    const res = await this.client.im.message.reply({
      path: { message_id: message.id },
      data: { msg_type: "interactive", content: markdownCard(placeholder) },
    });
    const replyId = res.data?.message_id;
    return {
      update: async (text: string, done: boolean) => {
        if (!replyId) return;
        const [first, ...rest] = splitForCard(text);
        await this.client.im.message.patch({ path: { message_id: replyId }, data: { content: markdownCard(first ?? "") } });
        if (!done) return;
        // Text beyond one card goes out as follow-up replies once the answer is final.
        for (const extra of rest) {
          await this.client.im.message.reply({ path: { message_id: message.id }, data: { msg_type: "interactive", content: markdownCard(extra) } });
        }
      },
    };
  }
}

/** Feishu cards cap content size; keep each card well under it. */
export function splitForCard(text: string, max = 8000): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Tenant (bot) scopes the bot needs; any one scope in a group is enough. */
const NEEDED: { label: string; request: string; anyOf: string[] }[] = [
  { label: "接收单聊消息", request: "im:message.p2p_msg:readonly", anyOf: ["im:message.p2p_msg:readonly", "im:message", "im:message:readonly"] },
  { label: "接收群里 @机器人 的消息", request: "im:message.group_at_msg:readonly", anyOf: ["im:message.group_at_msg:readonly", "im:message", "im:message:readonly"] },
  { label: "以应用身份发消息", request: "im:message:send_as_bot", anyOf: ["im:message:send_as_bot", "im:message", "im:message:send"] },
];

export interface FeishuHealth {
  missing: string[];
  missingScopes: string[];
  version: string | null;
  /** How many versions this app has published; more than one means it existed before. */
  versionCount: number;
  /** The app's name on the open platform; the bot's name follows it. */
  name: string | null;
}

/**
 * Checks the app as Feishu sees it right now: which bot (tenant) scopes are granted and which version
 * is published. Re-registering a personal-agent app (scan-to-create on an app already in use) can publish
 * a new version that silently drops these scopes; the connection still looks fine but no messages arrive.
 */
export async function checkFeishuApp(creds: FeishuCredentials): Promise<FeishuHealth> {
  const client = makeClient(creds);
  const res = (await client.request({ method: "GET", url: "/open-apis/application/v6/scopes" })) as {
    code?: number;
    msg?: string;
    data?: { scopes?: { scope_name: string; grant_status: number; scope_type?: string }[] };
  };
  if (res.code && res.code !== 0) throw new Error(`${res.msg ?? "读取应用权限失败"}（${res.code}）`);
  const granted = new Set((res.data?.scopes ?? []).filter((s) => s.grant_status === 1 && s.scope_type !== "user").map((s) => s.scope_name));
  const missingGroups = NEEDED.filter((n) => !n.anyOf.some((s) => granted.has(s)));
  let version: string | null = null;
  let versionCount = 0;
  let name: string | null = null;
  try {
    const app = (await client.request({ method: "GET", url: `/open-apis/application/v6/applications/${creds.appId}?lang=zh_cn` })) as {
      data?: { app?: { online_version_id?: string; app_name?: string } };
    };
    const online = app.data?.app?.online_version_id;
    name = app.data?.app?.app_name || null;
    const versions = (await client.request({ method: "GET", url: `/open-apis/application/v6/applications/${creds.appId}/app_versions?lang=zh_cn&page_size=10` })) as {
      data?: { items?: { version_id: string; version: string }[] };
    };
    const items = versions.data?.items ?? [];
    versionCount = items.length;
    version = (items.find((v) => v.version_id === online) ?? items[0])?.version ?? null;
  } catch {
    // The version is a nice-to-have; permissions are what matter.
  }
  return {
    missing: missingGroups.map((g) => g.label),
    missingScopes: missingGroups.map((g) => g.request),
    version,
    versionCount,
    name,
  };
}

export function permissionUrl(creds: FeishuCredentials, scopes: string[]): string {
  const host = creds.domain === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn";
  return `${host}/app/${creds.appId}/auth?q=${encodeURIComponent(scopes.join(","))}&op_from=openapi&token_type=tenant`;
}

interface VersionInfo {
  version: string;
  publishTime: number;
  tenant: string[];
  user: string[];
  events: string[];
}

export interface ReuseReport {
  /** The app existed before this scan (it has earlier published versions). */
  reused: boolean;
  versions: number;
  previousVersion: string | null;
  newVersion: string | null;
  /** Whether the scan itself published a new version (Feishu re-applied the personal-agent template). */
  republished: boolean;
  dropped: { tenant: string[]; user: string[]; events: string[] };
  /** Paste into 开放平台 → 权限管理 → 批量导入 to restore the scopes the previous version had. */
  restoreJson: string | null;
  permissionPage: string;
  eventPage: string;
}

async function listVersions(creds: FeishuCredentials): Promise<VersionInfo[]> {
  const client = makeClient(creds);
  const res = (await client.request({ method: "GET", url: `/open-apis/application/v6/applications/${creds.appId}/app_versions?lang=zh_cn&page_size=10` })) as {
    data?: { items?: { version: string; publish_time?: string; scopes?: { scope: string; token_types?: string[] }[]; event_infos?: { event_type: string }[] }[] };
  };
  return (res.data?.items ?? [])
    .map((v) => ({
      version: v.version,
      publishTime: Number(v.publish_time ?? 0) * 1000,
      tenant: (v.scopes ?? []).filter((s) => (s.token_types ?? []).includes("tenant")).map((s) => s.scope),
      user: (v.scopes ?? []).filter((s) => (s.token_types ?? []).includes("user")).map((s) => s.scope),
      events: (v.event_infos ?? []).map((e) => e.event_type),
    }))
    .sort((a, b) => b.publishTime - a.publishTime);
}

/** Pure comparison, exported for tests. */
export function compareVersions(list: VersionInfo[], scanStartedAt: number, appId: string, host = "https://open.feishu.cn"): ReuseReport {
  const [latest, previous] = list;
  const republished = Boolean(latest && latest.publishTime >= scanStartedAt - 60_000);
  const before = republished ? previous : latest;
  const after = latest;
  const minus = (a: string[] = [], b: string[] = []) => a.filter((x) => !b.includes(x)).sort();
  const dropped = republished && before && after ? { tenant: minus(before.tenant, after.tenant), user: minus(before.user, after.user), events: minus(before.events, after.events) } : { tenant: [], user: [], events: [] };
  const lost = dropped.tenant.length + dropped.user.length > 0;
  return {
    reused: list.length > 1,
    versions: list.length,
    previousVersion: before && before !== after ? before.version : null,
    newVersion: after?.version ?? null,
    republished,
    dropped,
    // Union of before and after, so importing never removes anything the new version needs.
    restoreJson: lost && before && after ? JSON.stringify({ scopes: { tenant: [...new Set([...after.tenant, ...before.tenant])].sort(), user: [...new Set([...after.user, ...before.user])].sort() } }, null, 2) : null,
    permissionPage: `${host}/app/${appId}/auth`,
    eventPage: `${host}/app/${appId}/event`,
  };
}

export async function inspectReuse(creds: FeishuCredentials, scanStartedAt: number): Promise<ReuseReport> {
  return compareVersions(await listVersions(creds), scanStartedAt, creds.appId, creds.domain === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn");
}
