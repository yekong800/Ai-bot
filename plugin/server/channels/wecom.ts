import { wecom } from "../modules";
import type { ChannelConnection, ChannelHooks, InboundMessage, ReplyHandle, TestResult } from "./types";
import { describeError } from "./types";

export interface WeComCredentials {
  botId: string;
  secret: string;
  wsUrl?: string;
}

type Frame = { headers: { req_id: string }; body?: Record<string, unknown> };

const quietLogger = {
  debug: () => {},
  info: () => {},
  warn: (...args: unknown[]) => console.warn("[ai-bot] wecom", ...args),
  error: (...args: unknown[]) => console.error("[ai-bot] wecom", ...args),
};

function makeClient(creds: WeComCredentials, extra: Record<string, unknown> = {}) {
  return new (wecom().WSClient)({ botId: creds.botId, secret: creds.secret, wsUrl: creds.wsUrl || undefined, logger: quietLogger, ...extra } as never);
}

/** Strips the leading "@机器人名" WeCom puts in group messages. */
export function stripMention(text: string): string {
  return text.replace(/^\s*@\S+\s*/, "").trim();
}

export async function testWeCom(creds: WeComCredentials): Promise<TestResult> {
  return new Promise<TestResult>((resolve) => {
    let settled = false;
    const client = makeClient(creds, { maxReconnectAttempts: 0, maxAuthFailureAttempts: 1 });
    const finish = (value: TestResult) => {
      if (settled) return;
      settled = true;
      try {
        client.disconnect();
      } catch {}
      resolve(value);
    };
    client.on("authenticated", () =>
      finish({ ok: true, platformName: null, error: null, warning: "同一个机器人只能有一处长连接，新连接会把旧连接挤掉。请确认它没有被其他程序使用。" }),
    );
    client.on("error", (err: Error) => finish({ ok: false, platformName: null, error: `认证失败：${err.message}（检查 Bot ID 和 Secret，机器人需为 API 模式、长连接）`, warning: null }));
    client.connect();
    setTimeout(() => finish({ ok: false, platformName: null, error: "15 秒内没有认证成功：检查网络和 Bot ID / Secret", warning: null }), 15_000);
  });
}

export class WeComConnection implements ChannelConnection {
  private client: ReturnType<typeof makeClient> | null = null;

  constructor(
    private readonly creds: WeComCredentials,
    private readonly hooks: ChannelHooks,
  ) {}

  identity() {
    return { name: null, id: this.creds.botId };
  }

  async start(): Promise<void> {
    this.hooks.onState("connecting");
    const client = makeClient(this.creds, { maxReconnectAttempts: -1 });
    this.client = client;
    client.on("authenticated", () => this.hooks.onState("connected"));
    client.on("disconnected", () => {
      if (this.client === client) this.hooks.onState("reconnecting");
    });
    client.on("error", (err: Error) => this.hooks.onState("failed", describeError(err)));
    client.on("event.disconnected_event", () =>
      this.hooks.onState("failed", "另一个程序用同一个机器人建立了长连接，把这里挤掉了。请停用另一处后点「重连」。"),
    );
    client.on("message.text", (frame: Frame) => this.handle(frame));
    client.on("event.enter_chat", (frame: Frame) => {
      this.hooks.onEnterChat?.(async (text) => {
        await client.replyWelcome(frame as never, { msgtype: "text", text: { content: text } });
      });
    });
    client.connect();
  }

  async stop(): Promise<void> {
    const client = this.client;
    this.client = null;
    try {
      client?.disconnect();
    } catch {}
  }

  private frames = new Map<string, Frame>();

  private handle(frame: Frame) {
    const body = (frame.body ?? {}) as { msgid?: string; chatid?: string; chattype?: string; from?: { userid?: string }; text?: { content?: string } };
    const chatType = body.chattype === "group" ? "group" : "p2p";
    const senderId = body.from?.userid ?? "";
    const message: InboundMessage = {
      id: body.msgid ?? frame.headers.req_id,
      chatId: chatType === "group" ? (body.chatid ?? "") : senderId,
      chatType,
      chatName: chatType === "group" ? "群聊" : `私聊 · ${senderId}`,
      senderId,
      senderName: senderId,
      text: stripMention(body.text?.content ?? ""),
      // WeCom only delivers group messages that @ the bot.
      mentioned: true,
    };
    this.frames.set(message.id, frame);
    setTimeout(() => this.frames.delete(message.id), 30 * 60_000);
    this.hooks.onMessage(message);
  }

  async reply(message: InboundMessage, placeholder: string): Promise<ReplyHandle> {
    const client = this.client;
    const frame = this.frames.get(message.id);
    if (!client || !frame) throw new Error("连接已断开，无法回复");
    const streamId = wecom().generateReqId("stream");
    await client.replyStream(frame as never, streamId, placeholder, false);
    return {
      update: async (text: string, done: boolean) => {
        await client.replyStream(frame as never, streamId, text.slice(0, 20000), done);
      },
    };
  }
}
