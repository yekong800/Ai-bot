import { describe, expect, it } from "vitest";
import { compareVersions } from "./feishu";

const v = (version: string, at: number, tenant: string[], user: string[] = [], events: string[] = []) => ({ version, publishTime: at, tenant, user, events });

describe("compareVersions", () => {
  const scanAt = 1_000_000_000;

  it("lists what the scan's republish dropped and restores the union", () => {
    const r = compareVersions(
      [
        v("1.0.8", scanAt + 30_000, ["im:message.group_at_msg:readonly"], ["im:message"]),
        v("1.0.6", scanAt - 86_400_000, ["im:message.group_at_msg:readonly", "im:message:send_as_bot", "im:message.p2p_msg:readonly"], ["im:message", "calendar:calendar:read"], ["im.message.receive_v1"]),
      ],
      scanAt,
      "cli_x",
    );
    expect(r.republished).toBe(true);
    expect(r.previousVersion).toBe("1.0.6");
    expect(r.newVersion).toBe("1.0.8");
    expect(r.dropped).toEqual({ tenant: ["im:message.p2p_msg:readonly", "im:message:send_as_bot"], user: ["calendar:calendar:read"], events: ["im.message.receive_v1"] });
    const json = JSON.parse(r.restoreJson!);
    expect(json.scopes.tenant).toEqual(["im:message.group_at_msg:readonly", "im:message.p2p_msg:readonly", "im:message:send_as_bot"]);
    expect(json.scopes.user).toEqual(["calendar:calendar:read", "im:message"]);
    expect(r.permissionPage).toBe("https://open.feishu.cn/app/cli_x/auth");
  });

  it("reports nothing dropped when the scan did not publish", () => {
    const r = compareVersions([v("1.0.3", scanAt - 3_600_000, ["a"]), v("1.0.2", scanAt - 7_200_000, ["a", "b"])], scanAt, "cli_x");
    expect(r.republished).toBe(false);
    expect(r.dropped.tenant).toEqual([]);
    expect(r.restoreJson).toBeNull();
  });

  it("treats a single version as a new app", () => {
    const r = compareVersions([v("1.0.0", scanAt + 5_000, ["a"])], scanAt, "cli_x");
    expect(r.reused).toBe(false);
    expect(r.restoreJson).toBeNull();
  });
});
