import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import {
  AccessSchema,
  BotDraftSchema,
  BotViewSchema,
  ChannelSchema,
  ChatMappingSchema,
  LogEntrySchema,
  RoleSchema,
  RouteSchema,
} from "./model";

const Ok = z.object({ ok: z.literal(true) });

export const listBots = defineRpc({
  name: "bots.list",
  input: z.object({}),
  output: z.object({ bots: z.array(BotViewSchema), lastOwner: z.string().nullable() }),
});

export const getBot = defineRpc({
  name: "bots.get",
  input: z.object({ id: z.string() }),
  output: z.object({ bot: BotViewSchema, chats: z.array(ChatMappingSchema), logs: z.array(LogEntrySchema) }),
});

export const createBot = defineRpc({
  name: "bots.create",
  input: z.object({ draft: BotDraftSchema }),
  output: z.object({ id: z.string() }),
});

export const updateBot = defineRpc({
  name: "bots.update",
  input: z.object({
    id: z.string(),
    patch: z.object({
      name: z.string().min(1).optional(),
      owner: z.string().min(1).optional(),
      role: RoleSchema.optional(),
      route: RouteSchema.optional(),
      access: AccessSchema.optional(),
    }),
  }),
  output: Ok,
});

export const setBotEnabled = defineRpc({
  name: "bots.set-enabled",
  input: z.object({ id: z.string(), enabled: z.boolean() }),
  output: Ok,
});

export const reconnectBot = defineRpc({ name: "bots.reconnect", input: z.object({ id: z.string() }), output: Ok });

export const removeBot = defineRpc({
  name: "bots.remove",
  input: z.object({ id: z.string(), archiveAgents: z.boolean() }),
  output: Ok,
});

export const replaceCredentials = defineRpc({
  name: "bots.replace-credentials",
  input: z.object({ id: z.string(), credentials: z.record(z.string(), z.string()) }),
  output: Ok,
});

export const testCredentials = defineRpc({
  name: "bots.test",
  input: z.object({ channel: ChannelSchema, credentials: z.record(z.string(), z.string()) }),
  output: z.object({ ok: z.boolean(), platformName: z.string().nullable(), error: z.string().nullable(), warning: z.string().nullable() }),
});

export const resetChat = defineRpc({
  name: "bots.reset-chat",
  input: z.object({ id: z.string(), chatKey: z.string() }),
  output: Ok,
});

export const QrMatrixSchema = z.object({ size: z.number(), cells: z.string() });
export type QrMatrix = z.infer<typeof QrMatrixSchema>;

/** Scan-to-create a Feishu bot app. The app secret stays in the daemon's scan session. */
export const beginScan = defineRpc({
  name: "scan.begin",
  input: z.object({}),
  output: z.object({ sessionId: z.string(), url: z.string(), qr: QrMatrixSchema, expiresAt: z.string() }),
});

export const pollScan = defineRpc({
  name: "scan.poll",
  input: z.object({ sessionId: z.string() }),
  output: z.object({
    state: z.enum(["pending", "done", "expired", "denied", "error"]),
    appId: z.string().nullable(),
    platformName: z.string().nullable(),
    ownerName: z.string().nullable(),
    error: z.string().nullable(),
  }),
});

export const listProviders = defineRpc({
  name: "providers.list",
  input: z.object({}),
  output: z.object({ models: z.array(z.object({ value: z.string(), label: z.string(), isDefault: z.boolean() })) }),
});

export const checkDirectory = defineRpc({
  name: "fs.check-directory",
  input: z.object({ path: z.string() }),
  output: z.object({ exists: z.boolean(), resolved: z.string() }),
});
