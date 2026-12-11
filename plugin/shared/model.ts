import { z } from "zod";

/** Platforms a bot can live on. Both receive and send over a long connection. */
export const ChannelSchema = z.enum(["feishu", "wecom"]);
export type Channel = z.infer<typeof ChannelSchema>;

export const CHANNELS: Record<Channel, { label: string; short: string; credFields: { key: string; label: string; secret: boolean }[] }> = {
  feishu: {
    label: "飞书 · 应用机器人",
    short: "飞书",
    credFields: [
      { key: "appId", label: "App ID", secret: false },
      { key: "appSecret", label: "App Secret", secret: true },
    ],
  },
  wecom: {
    label: "企业微信 · 智能机器人",
    short: "企业微信",
    credFields: [
      { key: "botId", label: "Bot ID", secret: false },
      { key: "secret", label: "Secret", secret: true },
    ],
  },
};

/**
 * What a bot can do. The user picks these; nothing is preset. A capability that is not ready yet is
 * still selectable so the role can be described, but the bot tells people it is not available.
 */
export const CAPABILITIES = {
  chat: { label: "对话问答", desc: "交给 Agent 回答", scopes: "收发消息", ready: true },
  dev: { label: "开发任务", desc: "在工作区里查代码、改代码、跑测试", scopes: "收发消息", ready: true, confirm: "改代码、提交前先确认" },
  docs: { label: "文档答疑", desc: "只根据工作区里的文档回答", scopes: "收发消息", ready: true },
  calendar: { label: "日程会议", desc: "约会议、找空闲、订会议室", scopes: "日历读写、会议室", ready: false, confirm: "创建、修改、删除日程前先确认" },
  rules: { label: "群消息规则", desc: "监听群消息并按规则处理", scopes: "获取群组中所有消息", ready: false },
  issues: { label: "问题跟踪", desc: "收集问题、跟进、联系负责人", scopes: "收发消息、通讯录基本信息", ready: false },
  sendAsMe: { label: "代我发消息", desc: "在对话里让 Bot 以你的飞书身份给同事发消息、发文件（需先在「私信」里授权）", scopes: "以用户身份发消息", ready: true, confirm: "每条发送前先确认" },
} as const;
export type Capability = keyof typeof CAPABILITIES;
export const CapabilitySchema = z.enum(Object.keys(CAPABILITIES) as [Capability, ...Capability[]]);

export const AudienceSchema = z.enum(["owner", "people", "chats", "everyone"]);
export type Audience = z.infer<typeof AudienceSchema>;
export const AUDIENCE_LABEL: Record<Audience, string> = { owner: "仅我", people: "指定人员", chats: "指定群", everyone: "所有人" };

export const RoleSchema = z.object({
  template: z.string(),
  intro: z.string(),
  instructions: z.string(),
  capabilities: z.array(CapabilitySchema),
  confirmWrites: z.boolean(),
  welcome: z.string(),
});
export type Role = z.infer<typeof RoleSchema>;

/** Starting points only. Every field is editable after picking one. */
export const ROLE_TEMPLATES: Record<string, { label: string; icon: string; desc: string; role: Omit<Role, "template">; audience: Audience; routeMode: RouteMode }> = {
  general: {
    label: "通用助手",
    icon: "MessageCircle",
    desc: "什么都可以问",
    audience: "owner",
    routeMode: "fixed",
    role: { intro: "通用助手，有问题直接问我。", instructions: "你是一个通用助手。回答简洁，不确定时先问清楚。", capabilities: ["chat"], confirmWrites: true, welcome: "你好，我是通用助手。直接发消息给我就行，发 /help 查看用法。" },
  },
  dev: {
    label: "研发助手",
    icon: "Code",
    desc: "查代码、改代码、跑测试",
    audience: "people",
    routeMode: "fixed",
    role: { intro: "研发助手，可以查代码、跑测试、改 bug。", instructions: "你是项目的研发助手，在当前工作区里工作。改代码或提交前先说明要做什么并等对方确认。回复要短，适合在手机上看。", capabilities: ["chat", "dev"], confirmWrites: true, welcome: "你好，我是研发助手。告诉我要查什么、跑什么，改代码前我会先跟你确认。" },
  },
  docs: {
    label: "文档答疑",
    icon: "BookOpen",
    desc: "只根据文档回答",
    audience: "everyone",
    routeMode: "per_chat",
    role: { intro: "文档答疑助手，只根据项目文档回答。", instructions: "你是文档答疑助手。只根据当前工作区里的文档回答，找不到就直接说不知道，不要编造。不要修改任何文件。", capabilities: ["chat", "docs"], confirmWrites: true, welcome: "你好，我可以回答项目文档里的问题。" },
  },
  meeting: {
    label: "会议日程",
    icon: "Calendar",
    desc: "约会议、找空闲、订会议室",
    audience: "everyone",
    routeMode: "per_chat",
    role: { intro: "会议日程助手，帮你约会议、找空闲、订会议室。", instructions: "你是会议日程助手。创建、修改、删除日程前必须先列出方案，等对方回复「确认」。", capabilities: ["chat", "calendar"], confirmWrites: true, welcome: "你好，我可以帮你约会议、找空闲时间。写操作前都会先跟你确认。" },
  },
  issues: {
    label: "问题跟踪",
    icon: "ClipboardList",
    desc: "收集问题，跟进到关闭",
    audience: "chats",
    routeMode: "per_chat",
    role: { intro: "项目问题跟踪助手：记录问题、提醒负责人。", instructions: "你是项目问题跟踪助手。把群里反馈的问题整理成标题、端、优先级和复现步骤。", capabilities: ["rules", "issues"], confirmWrites: true, welcome: "你好，我会记录本群反馈的问题并提醒负责人。" },
  },
  blank: {
    label: "空白",
    icon: "PenLine",
    desc: "全部自己配置",
    audience: "owner",
    routeMode: "fixed",
    role: { intro: "", instructions: "", capabilities: [], confirmWrites: true, welcome: "" },
  },
};

export const RouteModeSchema = z.enum(["fixed", "per_chat"]);
export type RouteMode = z.infer<typeof RouteModeSchema>;

export const RouteSchema = z.object({
  mode: RouteModeSchema,
  /** Workspace directory the bot's agents run in. */
  cwd: z.string(),
  /** `provider/model`, e.g. claude/opus. */
  provider: z.string(),
});
export type Route = z.infer<typeof RouteSchema>;

export const AccessSchema = z.object({
  audience: AudienceSchema,
  /** Platform user ids allowed when audience is "people". */
  people: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Platform chat ids allowed when audience is "chats". */
  chats: z.array(z.object({ id: z.string(), name: z.string() })),
  requireMention: z.boolean(),
  perMinute: z.number().int().min(1).max(120),
  denyReply: z.string(),
});
export type Access = z.infer<typeof AccessSchema>;

export const BotSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Paseo user who added the bot. The daemon is shared, so this is how ownership is shown. */
  owner: z.string(),
  /** The owner's platform identity (open_id / userid), set by scan-to-create or by a claim code. */
  ownerPlatformId: z.string().optional(),
  ownerPlatformName: z.string().optional(),
  channel: ChannelSchema,
  domain: z.enum(["feishu", "lark"]).optional(),
  enabled: z.boolean(),
  role: RoleSchema,
  route: RouteSchema,
  access: AccessSchema,
  /** Last four characters of the main credential, for display. */
  credHint: z.string(),
  /** Code the owner sends to the bot to claim their platform identity. */
  claimCode: z.string().optional(),
  /** Last published platform app version seen by the health check. */
  appVersion: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Bot = z.infer<typeof BotSchema>;

export const ConnStateSchema = z.enum(["off", "connecting", "connected", "reconnecting", "failed"]);
export type ConnState = z.infer<typeof ConnStateSchema>;

/** Result of checking the platform app itself (permissions, published version), separate from the connection. */
export const HealthSchema = z.object({
  checkedAt: z.string(),
  ok: z.boolean(),
  /** What is missing, in plain words, e.g. "接收单聊消息". */
  missing: z.array(z.string()),
  /** Link that opens the permission page with the missing scopes preselected. */
  fixUrl: z.string().nullable(),
  /** Published app version, e.g. "1.0.8". */
  version: z.string().nullable(),
  /** Set when the published version changed since the bot was last checked. */
  versionChanged: z.object({ from: z.string(), to: z.string(), at: z.string() }).nullable(),
  /** The check itself failed (e.g. network); not proof of a problem. */
  error: z.string().nullable(),
});
export type Health = z.infer<typeof HealthSchema>;

export const StatusSchema = z.object({
  state: ConnStateSchema,
  since: z.string().nullable(),
  retries: z.number(),
  lastError: z.string().nullable(),
  platformName: z.string().nullable(),
  health: HealthSchema.nullable(),
});
export type BotStatus = z.infer<typeof StatusSchema>;

export const LogStatusSchema = z.enum(["pending", "replied", "denied", "failed", "command", "ignored"]);
export type LogStatus = z.infer<typeof LogStatusSchema>;

export const LogEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  chatId: z.string(),
  chatName: z.string(),
  chatType: z.enum(["p2p", "group"]),
  senderId: z.string(),
  senderName: z.string(),
  text: z.string(),
  agentId: z.string().nullable(),
  status: LogStatusSchema,
  ms: z.number().nullable(),
  steps: z.array(z.string()),
  error: z.string().nullable(),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const ChatMappingSchema = z.object({
  chatKey: z.string(),
  chatId: z.string(),
  chatName: z.string(),
  chatType: z.enum(["p2p", "group"]),
  agentId: z.string().nullable(),
  lastActive: z.string(),
  count: z.number(),
});
export type ChatMapping = z.infer<typeof ChatMappingSchema>;

export const StatsSchema = z.object({ today: z.number(), replied: z.number(), failed: z.number(), avgMs: z.number().nullable(), lastAt: z.string().nullable() });
export type BotStats = z.infer<typeof StatsSchema>;

export const BotViewSchema = BotSchema.extend({
  status: StatusSchema,
  stats: StatsSchema,
  /** Name of the 私信 account that belongs to the same Feishu account as this bot's owner, if any. */
  linkedDm: z.string().nullable(),
});
export type BotView = z.infer<typeof BotViewSchema>;

/** Draft sent from the add-bot wizard. Credentials travel once, to the daemon, and never come back. */
export const BotDraftSchema = z.object({
  name: z.string().min(1),
  owner: z.string().min(1),
  channel: ChannelSchema,
  credentials: z.record(z.string(), z.string()),
  /** Set when the bot came from scan-to-create; carries the creator's identity. */
  scanSessionId: z.string().optional(),
  role: RoleSchema,
  route: RouteSchema,
  access: AccessSchema,
});
export type BotDraft = z.infer<typeof BotDraftSchema>;

export function defaultAccess(audience: Audience): Access {
  return { audience, people: [], chats: [], requireMention: true, perMinute: 10, denyReply: "" };
}

export function roleFromTemplate(key: string): Role {
  const t = ROLE_TEMPLATES[key] ?? ROLE_TEMPLATES.blank!;
  return { template: key, ...t.role, capabilities: [...t.role.capabilities] };
}

export const CONN_LABEL: Record<ConnState, string> = {
  off: "已停用",
  connecting: "连接中",
  connected: "已连接",
  reconnecting: "重连中",
  failed: "连接失败",
};
