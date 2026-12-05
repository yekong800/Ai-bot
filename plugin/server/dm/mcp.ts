import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import { describeError } from "../channels/types";

/**
 * Some providers (e.g. the Team Work DeepSeek bridge) don't pass Paseo plugin tools to the model but do
 * accept MCP servers. This serves the same 私信 tools over MCP (streamable HTTP, JSON responses) on
 * 127.0.0.1, one unguessable URL per session, so the tools reach every kind of agent.
 */
interface Binding {
  agent: { id: string; cwd: string; title: string | null };
  tools: AgentToolDefinition[];
}

function schemaOf(t: AgentToolDefinition): unknown {
  try {
    const json = (z as unknown as { toJSONSchema?: (s: unknown) => Record<string, unknown> }).toJSONSchema?.(t.input);
    if (json) {
      const { $schema: _drop, ...rest } = json;
      return rest;
    }
  } catch {}
  return { type: "object" };
}

export class DmMcpServer {
  private server: http.Server | null = null;
  private port = 0;
  private bindings = new Map<string, Binding>();
  private byAgent = new Map<string, string>();

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    await new Promise<void>((resolve) => (s ? s.close(() => resolve()) : resolve()));
  }

  /** Returns the URL this session should use; replaces the session's previous binding. */
  bind(agent: Binding["agent"], tools: AgentToolDefinition[]): string {
    const old = this.byAgent.get(agent.id);
    if (old) this.bindings.delete(old);
    const token = randomBytes(24).toString("hex");
    this.bindings.set(token, { agent, tools });
    this.byAgent.set(agent.id, token);
    return `http://127.0.0.1:${this.port}/mcp/${token}`;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const token = /^\/mcp\/([a-f0-9]{48})$/.exec(req.url ?? "")?.[1];
    const binding = token ? this.bindings.get(token) : undefined;
    if (!binding) return void res.writeHead(404).end();
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1_000_000) return void res.writeHead(413).end();
    }
    let msg: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(body);
    } catch {
      return void this.reply(res, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (msg.id === undefined || msg.id === null) return void res.writeHead(202).end(); // notification
    const result = await this.dispatch(binding, msg.method ?? "", msg.params ?? {}).catch((error: unknown) => ({ __error: describeError(error) }));
    if (result && typeof result === "object" && "__error" in result) {
      return void this.reply(res, { jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String((result as { __error: string }).__error) } });
    }
    this.reply(res, { jsonrpc: "2.0", id: msg.id, result });
  }

  private reply(res: http.ServerResponse, payload: unknown) {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
  }

  private async dispatch(binding: Binding, method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "ai-bot-dm", version: "0.1.0" },
          instructions: "ai-bot 私信工具：用户要求私信、发消息或发文件给某个同事时使用 dm_prepare，再在用户回复「确认」后调用 dm_send。",
        };
      case "ping":
        return {};
      case "tools/list":
        return { tools: binding.tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: schemaOf(t) })) };
      case "tools/call": {
        const tool = binding.tools.find((t) => t.name === params.name);
        if (!tool) throw new Error(`未知工具：${String(params.name)}`);
        const parsed = tool.input.safeParse(params.arguments ?? {});
        if (!parsed.success) return { isError: true, content: [{ type: "text", text: `参数不对：${parsed.error.message}` }] };
        try {
          const out = await tool.execute(parsed.data, {
            agent: { id: binding.agent.id, cwd: binding.agent.cwd, title: binding.agent.title, workspaceId: null, parentAgentId: null, provider: "" },
            paseo: null as never,
            signal: new AbortController().signal,
          });
          return { isError: Boolean(out.isError), content: [{ type: "text", text: out.text ?? "" }], ...(out.structuredContent ? { structuredContent: out.structuredContent } : {}) };
        } catch (error) {
          return { isError: true, content: [{ type: "text", text: describeError(error) }] };
        }
      }
      default:
        throw new Error(`不支持的方法：${method}`);
    }
  }
}
