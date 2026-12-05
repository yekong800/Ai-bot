import { createRequire } from "node:module";
import path from "node:path";
import type * as LarkSdk from "@larksuiteoapi/node-sdk";
import type * as QRCodeLib from "qrcode";
import type * as WeComSdk from "@wecom/aibot-node-sdk";

/**
 * The daemon bundles plugin server code, and inlining these SDKs breaks them (they use __dirname,
 * native protobuf loading, etc.). Load them at runtime from the plugin's own node_modules instead.
 * `load` is not a literal `require`, so the bundler leaves these calls alone.
 */
let load: NodeRequire = createRequire(path.join(process.cwd(), "package.json"));

export function initModules(pluginDirectory: string | undefined) {
  if (pluginDirectory) load = createRequire(path.join(pluginDirectory, "package.json"));
}

export const lark = (): typeof LarkSdk => load("@larksuiteoapi/node-sdk");
export const wecom = (): typeof WeComSdk => load("@wecom/aibot-node-sdk");
export const qrcode = (): typeof QRCodeLib => load("qrcode");
