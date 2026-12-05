import { createReadStream } from "node:fs";
import path from "node:path";
import { lark } from "../modules";

/**
 * Feishu calls made as a user. Authorization is the OAuth device flow (RFC 8628) Feishu's own
 * OpenClaw plugin uses: no redirect URL, the daemon polls while the user scans with the Feishu app.
 */
export type Domain = "feishu" | "lark";

const ACCOUNTS: Record<Domain, string> = { feishu: "https://accounts.feishu.cn", lark: "https://accounts.larksuite.com" };
const OPEN: Record<Domain, string> = { feishu: "https://open.feishu.cn", lark: "https://open.larksuite.com" };

/** What 私信 needs: send as the user, upload/read message resources, find colleagues, know who they are. */
export const DM_SCOPES = ["im:message", "im:message.send_as_user", "contact:user:search", "offline_access"];

export interface AppCreds {
  appId: string;
  appSecret: string;
  domain: Domain;
}

export interface UserToken {
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
  scope: string;
}

async function postForm(url: string, form: Record<string, string>, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(form).toString() });
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`飞书返回了无法识别的内容（HTTP ${res.status}）`);
  }
}

export async function beginDeviceAuth(app: AppCreds, scopes = DM_SCOPES) {
  const data = await postForm(
    `${ACCOUNTS[app.domain]}/oauth/v1/device_authorization`,
    { client_id: app.appId, scope: scopes.join(" ") },
    { Authorization: `Basic ${Buffer.from(`${app.appId}:${app.appSecret}`).toString("base64")}` },
  );
  if (data.error || !data.device_code) throw new Error(`发起授权失败：${String(data.error_description ?? data.error ?? "飞书没有返回授权码")}`);
  return {
    deviceCode: String(data.device_code),
    url: String(data.verification_uri_complete ?? data.verification_uri),
    expiresIn: Number(data.expires_in ?? 240),
    interval: Number(data.interval ?? 5),
  };
}

function tokenFrom(data: Record<string, unknown>): UserToken {
  const now = Date.now();
  const expiresIn = Number(data.expires_in ?? 7200);
  const refreshToken = String(data.refresh_token ?? "");
  return {
    accessToken: String(data.access_token),
    accessExpiresAt: now + expiresIn * 1000,
    refreshToken,
    refreshExpiresAt: now + (refreshToken ? Number(data.refresh_token_expires_in ?? 604800) : expiresIn) * 1000,
    scope: String(data.scope ?? ""),
  };
}

export type PollResult = { state: "pending" | "slow_down" } | { state: "done"; token: UserToken } | { state: "denied" | "expired" } | { state: "error"; error: string };

export async function pollDeviceAuth(app: AppCreds, deviceCode: string): Promise<PollResult> {
  const data = await postForm(`${OPEN[app.domain]}/open-apis/authen/v2/oauth/token`, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: app.appId,
    client_secret: app.appSecret,
  });
  if (!data.error && data.access_token) return { state: "done", token: tokenFrom(data) };
  const error = String(data.error ?? "");
  if (error === "authorization_pending") return { state: "pending" };
  if (error === "slow_down") return { state: "slow_down" };
  if (error === "access_denied") return { state: "denied" };
  if (error === "expired_token" || error === "invalid_grant") return { state: "expired" };
  return { state: "error", error: String(data.error_description ?? error ?? "未知错误") };
}

export async function refreshUserToken(app: AppCreds, token: UserToken): Promise<UserToken | null> {
  if (!token.refreshToken || Date.now() >= token.refreshExpiresAt) return null;
  const data = await postForm(`${OPEN[app.domain]}/open-apis/authen/v2/oauth/token`, {
    grant_type: "refresh_token",
    refresh_token: token.refreshToken,
    client_id: app.appId,
    client_secret: app.appSecret,
  });
  const code = data.code as number | undefined;
  if ((code !== undefined && code !== 0) || data.error || !data.access_token) return null;
  return tokenFrom(data);
}

async function userApi<T>(app: AppCreds, accessToken: string, method: "GET" | "POST", apiPath: string, body?: unknown): Promise<T> {
  const res = await fetch(`${OPEN[app.domain]}${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; data?: T };
  if (data.code !== 0) throw new FeishuError(data.code ?? res.status, data.msg ?? `HTTP ${res.status}`);
  return data.data as T;
}

export class FeishuError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`${message}（${code}）`);
  }
  /** Permission or tenant-policy refusals, as opposed to bad input. */
  get isPermission() {
    return [99991672, 99991679, 230027, 99991663, 99991668].includes(this.code) || /permission|scope|权限/i.test(this.message);
  }
}

export async function whoAmI(app: AppCreds, accessToken: string): Promise<{ openId: string; name: string }> {
  const data = await userApi<{ open_id: string; name: string }>(app, accessToken, "GET", "/open-apis/authen/v1/user_info");
  return { openId: data.open_id, name: data.name };
}

export interface Contact {
  openId: string;
  name: string;
  department: string;
}

export async function searchUsers(app: AppCreds, accessToken: string, query: string): Promise<Contact[]> {
  const data = await userApi<{ users?: { open_id: string; name: string; department_ids?: string[]; en_name?: string }[] }>(
    app,
    accessToken,
    "GET",
    `/open-apis/search/v1/user?query=${encodeURIComponent(query)}&page_size=10`,
  );
  return (data.users ?? []).map((u) => ({ openId: u.open_id, name: u.name, department: (u.department_ids ?? []).length ? `${u.department_ids!.length} 个部门` : "" }));
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);

function fileType(name: string): string {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".doc" || ext === ".docx") return "doc";
  if (ext === ".xls" || ext === ".xlsx") return "xls";
  if (ext === ".ppt" || ext === ".pptx") return "ppt";
  if (ext === ".mp4") return "mp4";
  return "stream";
}

function appClient(app: AppCreds) {
  const L = lark();
  return new L.Client({ appId: app.appId, appSecret: app.appSecret, domain: app.domain === "lark" ? L.Domain.Lark : L.Domain.Feishu, loggerLevel: L.LoggerLevel.warn });
}

/** Uploads with the app's credentials (as Feishu's own plugin does); the key is then sent as the user. */
export async function uploadForMessage(app: AppCreds, filePath: string): Promise<{ msgType: "image" | "file"; content: string }> {
  const client = appClient(app);
  const name = path.basename(filePath);
  if (IMAGE_EXT.has(path.extname(name).toLowerCase())) {
    const res = (await client.im.image.create({ data: { image_type: "message", image: createReadStream(filePath) } })) as { image_key?: string; data?: { image_key?: string } } | null;
    const key = res?.data?.image_key ?? res?.image_key;
    if (!key) throw new Error(`图片上传失败：${name}`);
    return { msgType: "image", content: JSON.stringify({ image_key: key }) };
  }
  const res = (await client.im.file.create({ data: { file_type: fileType(name) as "stream", file_name: name, file: createReadStream(filePath) } })) as { file_key?: string; data?: { file_key?: string } } | null;
  const key = res?.data?.file_key ?? res?.file_key;
  if (!key) throw new Error(`文件上传失败：${name}`);
  return { msgType: "file", content: JSON.stringify({ file_key: key }) };
}

export async function sendAsUser(app: AppCreds, accessToken: string, openId: string, msgType: string, content: string): Promise<void> {
  await userApi(app, accessToken, "POST", "/open-apis/im/v1/messages?receive_id_type=open_id", { receive_id: openId, msg_type: msgType, content });
}

export async function sendAsBot(app: AppCreds, openId: string, msgType: string, content: string): Promise<void> {
  const client = appClient(app);
  const res = (await client.im.message.create({ params: { receive_id_type: "open_id" }, data: { receive_id: openId, msg_type: msgType, content } })) as { code?: number; msg?: string } | null;
  if (res && res.code !== undefined && res.code !== 0) throw new FeishuError(res.code, res.msg ?? "发送失败");
}
