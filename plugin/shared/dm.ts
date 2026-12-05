import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { QrMatrixSchema } from "./rpc";

/** A Feishu account authorized to send direct messages as its owner. Tokens never leave the daemon. */
export const DmAccountViewSchema = z.object({
  id: z.string(),
  owner: z.string(),
  /** The Feishu bot whose app credentials are used for authorization and file upload. */
  botId: z.string(),
  botName: z.string(),
  openId: z.string(),
  name: z.string(),
  scope: z.string(),
  refreshExpiresAt: z.string(),
  status: z.enum(["ok", "expired"]),
  createdAt: z.string(),
  /** Feishu bots claimed by the same Feishu account; they can send 私信 for their owner. */
  linkedBots: z.array(z.string()),
});
export type DmAccountView = z.infer<typeof DmAccountViewSchema>;

export const DmConfirmSchema = z.enum(["always", "text_known"]);
export type DmConfirm = z.infer<typeof DmConfirmSchema>;

export const DmSettingsSchema = z.object({
  enabledAgents: z.array(z.object({ agentId: z.string(), title: z.string(), cwd: z.string(), accountId: z.string(), enabledAt: z.string() })),
  autoWorkspaces: z.array(z.object({ path: z.string(), accountId: z.string() })),
  confirm: DmConfirmSchema,
  signature: z.string(),
  perPersonPerHour: z.number().int().min(1).max(60),
});
export type DmSettings = z.infer<typeof DmSettingsSchema>;

export const DEFAULT_DM_SETTINGS: DmSettings = { enabledAgents: [], autoWorkspaces: [], confirm: "always", signature: "", perPersonPerHour: 5 };

export const DmSentSchema = z.object({
  id: z.string(),
  at: z.string(),
  accountId: z.string(),
  asBot: z.boolean(),
  to: z.array(z.object({ id: z.string(), name: z.string(), ok: z.boolean(), error: z.string().nullable() })),
  text: z.string(),
  files: z.array(z.object({ name: z.string(), size: z.number() })),
  source: z.string(),
});
export type DmSent = z.infer<typeof DmSentSchema>;

export const dmState = defineRpc({
  name: "dm.state",
  input: z.object({}),
  output: z.object({
    accounts: z.array(DmAccountViewSchema),
    settings: DmSettingsSchema,
    sent: z.array(DmSentSchema),
    feishuBots: z.array(z.object({ id: z.string(), name: z.string(), owner: z.string() })),
  }),
});

export const dmAuthBegin = defineRpc({
  name: "dm.auth-begin",
  input: z.object({ botId: z.string(), owner: z.string() }),
  output: z.object({ sessionId: z.string(), url: z.string(), qr: QrMatrixSchema, expiresAt: z.string(), scope: z.string() }),
});

export const dmAuthPoll = defineRpc({
  name: "dm.auth-poll",
  input: z.object({ sessionId: z.string() }),
  output: z.object({ state: z.enum(["pending", "done", "expired", "denied", "error"]), name: z.string().nullable(), error: z.string().nullable() }),
});

export const dmRemoveAccount = defineRpc({ name: "dm.remove-account", input: z.object({ id: z.string() }), output: z.object({ ok: z.literal(true) }) });

export const dmUpdateSettings = defineRpc({
  name: "dm.update-settings",
  input: z.object({
    autoWorkspaces: DmSettingsSchema.shape.autoWorkspaces.optional(),
    confirm: DmConfirmSchema.optional(),
    signature: z.string().optional(),
    perPersonPerHour: z.number().int().min(1).max(60).optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
});

/** Turn direct messages on or off for one agent session (the /dm slash command and the 开启范围 page). */
export const dmSetAgent = defineRpc({
  name: "dm.set-agent",
  input: z.object({ agentId: z.string(), enabled: z.boolean(), accountId: z.string().optional(), who: z.string().optional() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
