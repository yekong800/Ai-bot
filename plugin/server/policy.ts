import type { Bot } from "../shared/model";
import type { InboundMessage } from "./channels/types";

export type AccessDecision = { allowed: true } | { allowed: false; reason: string };

/** Who may talk to the bot. Unclaimed "owner only" bots refuse everyone until the owner claims. */
export function checkAccess(bot: Bot, message: InboundMessage): AccessDecision {
  const a = bot.access;
  switch (a.audience) {
    case "everyone":
      return { allowed: true };
    case "owner":
      if (!bot.ownerPlatformId) return { allowed: false, reason: "仅本人可用，但还没有认领本人身份" };
      return message.senderId === bot.ownerPlatformId ? { allowed: true } : { allowed: false, reason: "仅本人可用" };
    case "people":
      if (message.senderId === bot.ownerPlatformId) return { allowed: true };
      return a.people.some((p) => p.id === message.senderId) ? { allowed: true } : { allowed: false, reason: "发送人不在允许名单" };
    case "chats":
      if (message.senderId === bot.ownerPlatformId) return { allowed: true };
      return message.chatType === "group" && a.chats.some((c) => c.id === message.chatId)
        ? { allowed: true }
        : { allowed: false, reason: "不是允许的群" };
  }
}

export type Command = { kind: "help" } | { kind: "new" } | { kind: "stop" } | { kind: "status" } | { kind: "claim"; code: string };

export function parseCommand(text: string): Command | null {
  const t = text.trim();
  const claim = /^认领\s*(\d{6})$/.exec(t);
  if (claim) return { kind: "claim", code: claim[1]! };
  const m = /^\/(help|new|stop|status)\b/i.exec(t);
  if (!m) return null;
  return { kind: m[1]!.toLowerCase() as "help" | "new" | "stop" | "status" };
}

/** Sliding one-minute window per chat. */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  allow(key: string, perMinute: number, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= perMinute) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

/** Remembers recently seen message ids so redelivered events run once. */
export class Dedupe {
  private seen = new Map<string, number>();

  constructor(private readonly max = 5000) {}

  firstTime(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.set(id, Date.now());
    if (this.seen.size > this.max) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }
}

/** Direct chats map per sender; group chats per group. */
export function chatKeyOf(message: InboundMessage): string {
  return message.chatType === "p2p" ? `u:${message.senderId}` : `g:${message.chatId}`;
}

export const FIXED_KEY = "__fixed__";
/** Mapping key of the bot's own chat in Buddy (not a platform chat). */
export const BUDDY_KEY = "buddy";
