import { describe, expect, it } from "vitest";
import { describeScope, splitScopes } from "./scopes";

describe("scopes", () => {
  it("describes known and composed scopes in Chinese", () => {
    expect(describeScope("im:message.send_as_user")).toBe("以你的身份发送消息");
    expect(describeScope("base:record:create")).toBe("多维表格 · 记录 · 创建");
    expect(describeScope("unknown_thing")).toBe("（未收录的权限）");
  });
  it("puts the scopes 私信 uses first", () => {
    const r = splitScopes("wiki:node:read im:message offline_access contact:user:search");
    expect(r.used).toEqual(["im:message", "contact:user:search", "offline_access"]);
    expect(r.missing).toEqual(["im:message.send_as_user", "im:resource"]);
    expect(r.other).toEqual(["wiki:node:read"]);
  });
});
