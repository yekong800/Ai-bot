import { randomUUID } from "node:crypto";
import type { QrMatrix } from "../shared/rpc";
import { botInfo, checkFeishuApp, inspectReuse, permissionUrl, type ReuseReport } from "./channels/feishu";
import { qrcode } from "./modules";
import { describeError } from "./channels/types";

/**
 * Scan-to-create a Feishu bot app. Same flow Feishu's own OpenClaw installer uses: the user scans
 * with the Feishu app, Feishu creates a personal bot app, and polling returns its App ID / Secret and
 * the creator's open_id. The endpoint is not in the public docs, so callers keep a manual fallback.
 */
const ACCOUNTS = { feishu: "https://accounts.feishu.cn", lark: "https://accounts.larksuite.com" } as const;
const PATH = "/oauth/v1/app/registration";

export interface ScanResult {
  appId: string;
  appSecret: string;
  domain: "feishu" | "lark";
  openId: string | null;
  platformName: string | null;
  /** Self-check right after scanning: Feishu may hand back an existing personal-agent app and republish it. */
  check: ScanCheck | null;
}

export interface ScanCheck {
  reused: boolean;
  versions: number;
  missing: string[];
  fixUrl: string | null;
  /** What Feishu's republish removed compared with the version before the scan. */
  reuse: ReuseReport | null;
}

interface Session {
  id: string;
  deviceCode: string;
  interval: number;
  startedAt: number;
  expiresAt: number;
  nextPollAt: number;
  domain: "feishu" | "lark";
  state: "pending" | "done" | "expired" | "denied" | "error";
  error: string | null;
  result: ScanResult | null;
}

async function post(domain: "feishu" | "lark", form: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(ACCOUNTS[domain] + PATH, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`飞书返回了无法识别的内容（HTTP ${res.status}）`);
  }
}

export function qrMatrix(text: string): QrMatrix {
  const qr = qrcode().create(text, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  let cells = "";
  for (let i = 0; i < size * size; i++) cells += qr.modules.data[i] ? "1" : "0";
  return { size, cells };
}

export class ScanSessions {
  private sessions = new Map<string, Session>();

  async begin(): Promise<{ sessionId: string; url: string; qr: QrMatrix; expiresAt: string }> {
    this.prune();
    const init = await post("feishu", { action: "init" });
    const methods = (init.supported_auth_methods as string[] | undefined) ?? [];
    if (!methods.includes("client_secret")) throw new Error("飞书当前不支持扫码创建机器人，请改用「已有应用，手填凭据」");
    const begin = await post("feishu", { action: "begin", archetype: "PersonalAgent", auth_method: "client_secret", request_user_info: "open_id" });
    const deviceCode = begin.device_code as string | undefined;
    const uri = begin.verification_uri_complete as string | undefined;
    if (!deviceCode || !uri) throw new Error(`扫码创建失败：${String(begin.error_description ?? begin.error ?? "飞书没有返回二维码")}`);
    const url = new URL(uri);
    url.searchParams.set("from", "onboard");
    const interval = Number(begin.interval ?? 5);
    const expireIn = Number(begin.expire_in ?? 600);
    const session: Session = {
      id: randomUUID(),
      deviceCode,
      interval,
      startedAt: Date.now(),
      expiresAt: Date.now() + expireIn * 1000,
      nextPollAt: Date.now() + interval * 1000,
      domain: "feishu",
      state: "pending",
      error: null,
      result: null,
    };
    this.sessions.set(session.id, session);
    return { sessionId: session.id, url: url.toString(), qr: qrMatrix(url.toString()), expiresAt: new Date(session.expiresAt).toISOString() };
  }

  /** Polls Feishu at most once per interval; extra calls return the cached state. */
  async poll(id: string): Promise<Session> {
    const s = this.sessions.get(id);
    if (!s) return { id, deviceCode: "", interval: 5, startedAt: 0, expiresAt: 0, nextPollAt: 0, domain: "feishu", state: "expired", error: null, result: null };
    if (s.state !== "pending") return s;
    if (Date.now() > s.expiresAt) {
      s.state = "expired";
      return s;
    }
    if (Date.now() < s.nextPollAt) return s;
    s.nextPollAt = Date.now() + s.interval * 1000;
    try {
      let res = await post(s.domain, { action: "poll", device_code: s.deviceCode });
      const brand = (res.user_info as { tenant_brand?: string } | undefined)?.tenant_brand;
      if (brand === "lark" && s.domain !== "lark") {
        s.domain = "lark";
        res = await post("lark", { action: "poll", device_code: s.deviceCode });
      }
      if (res.client_id && res.client_secret) {
        const result: ScanResult = {
          appId: String(res.client_id),
          appSecret: String(res.client_secret),
          domain: s.domain,
          openId: (res.user_info as { open_id?: string } | undefined)?.open_id ?? null,
          platformName: null,
          check: null,
        };
        try {
          result.platformName = (await botInfo(result)).name;
        } catch {
          // A brand-new app can take a moment before the bot API answers; the name is optional.
        }
        try {
          const h = await checkFeishuApp(result);
          const reuse = h.versionCount > 1 ? await inspectReuse(result, s.startedAt).catch(() => null) : null;
          result.check = { reused: h.versionCount > 1, versions: h.versionCount, missing: h.missing, fixUrl: h.missing.length ? permissionUrl(result, h.missingScopes) : null, reuse };
        } catch {
          // Best effort; the bot's own health check runs again after it connects.
        }
        s.result = result;
        s.state = "done";
        return s;
      }
      const error = res.error as string | undefined;
      if (error === "authorization_pending") return s;
      if (error === "slow_down") s.interval += 5;
      else if (error === "access_denied") s.state = "denied";
      else if (error === "expired_token") s.state = "expired";
      else if (error) {
        s.state = "error";
        s.error = `${error}${res.error_description ? `：${String(res.error_description)}` : ""}`;
      }
    } catch (err) {
      // Network blips do not end the session; the next poll retries.
      s.error = describeError(err);
    }
    return s;
  }

  /** Hands the created app's credentials to bot creation exactly once. */
  take(id: string): ScanResult | null {
    const s = this.sessions.get(id);
    if (!s || s.state !== "done" || !s.result) return null;
    this.sessions.delete(id);
    return s.result;
  }

  private prune() {
    const cutoff = Date.now() - 30 * 60_000;
    for (const [id, s] of this.sessions) if (s.expiresAt < cutoff) this.sessions.delete(id);
  }
}
