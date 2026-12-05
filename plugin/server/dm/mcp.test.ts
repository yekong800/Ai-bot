import { defineAgentTool } from "@getpaseo/plugin/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DmMcpServer } from "./mcp";

describe("DmMcpServer", () => {
  const mcp = new DmMcpServer();
  let url = "";
  beforeAll(async () => {
    await mcp.start();
    const echo = defineAgentTool({
      name: "dm_echo",
      description: "echo",
      input: z.object({ text: z.string() }),
      execute: async ({ text }, ctx) => ({ text: `${ctx.agent.id}:${ctx.agent.cwd}:${text}` }),
    });
    url = mcp.bind({ id: "agent-1", cwd: "/repo", title: null }, [echo]);
  });
  afterAll(async () => {
    await mcp.stop();
  });

  const rpc = async (u: string, method: string, params: unknown = {}, id: number | null = 1) => {
    const res = await fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (res.status === 200 ? await res.json() : null) as any };
  };

  it("speaks MCP: initialize, list, call", async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/[a-f0-9]{48}$/);
    const init = await rpc(url, "initialize", { protocolVersion: "2025-06-18" });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect((await rpc(url, "notifications/initialized", {}, null)).status).toBe(202);
    const list = await rpc(url, "tools/list");
    expect(list.body.result.tools[0].name).toBe("dm_echo");
    expect(list.body.result.tools[0].inputSchema.properties.text.type).toBe("string");
    const call = await rpc(url, "tools/call", { name: "dm_echo", arguments: { text: "hi" } });
    expect(call.body.result.content[0].text).toBe("agent-1:/repo:hi");
    const bad = await rpc(url, "tools/call", { name: "dm_echo", arguments: { text: 1 } });
    expect(bad.body.result.isError).toBe(true);
  });

  it("rejects unknown tokens and rebinding invalidates the old URL", async () => {
    expect((await rpc(url.replace(/[a-f0-9]{48}$/, "0".repeat(48)), "tools/list")).status).toBe(404);
    const next = mcp.bind({ id: "agent-1", cwd: "/repo", title: null }, []);
    expect((await rpc(url, "tools/list")).status).toBe(404);
    expect((await rpc(next, "tools/list")).body.result.tools).toEqual([]);
  });
});
