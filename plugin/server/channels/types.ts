import type { ConnState } from "../../shared/model";

export interface InboundMessage {
  /** Platform message id; used to drop redelivered events. */
  id: string;
  chatId: string;
  chatType: "p2p" | "group";
  chatName: string;
  senderId: string;
  senderName: string;
  text: string;
  /** True when the bot was @-mentioned (always true for direct messages). */
  mentioned: boolean;
}

/** One reply in progress: shows a placeholder first, then updates in place. */
export interface ReplyHandle {
  update(text: string, done: boolean): Promise<void>;
}

export interface ChannelHooks {
  onMessage(message: InboundMessage): void;
  onState(state: ConnState, error?: string): void;
  /** A user opened a direct chat with the bot for the first time (WeCom only). */
  onEnterChat?(reply: (text: string) => Promise<void>): void;
}

export interface ChannelConnection {
  start(): Promise<void>;
  stop(): Promise<void>;
  reply(message: InboundMessage, placeholder: string): Promise<ReplyHandle>;
  /** Display name and platform id of the bot itself, when known. */
  identity(): { name: string | null; id: string | null };
}

export interface TestResult {
  ok: boolean;
  platformName: string | null;
  error: string | null;
  warning: string | null;
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
