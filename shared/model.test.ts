import { describe, expect, it } from "vitest";
import { FALLBACK_ORDER, FAMILIES, FAMILY_CLI, FAMILY_HEADING, FAMILY_LABEL, FAMILY_PORTABLE, FAMILY_SIGN_IN, fallbackFamilies } from "./model";
import { MAIN_ACCOUNT_ID, salvageState } from "../server/state";

describe("families", () => {
  it("give every family a row in each table and every subscription a place in the fallback order", () => {
    for (const table of [FAMILY_LABEL, FAMILY_HEADING, FAMILY_CLI, FAMILY_PORTABLE, FAMILY_SIGN_IN]) {
      expect(Object.keys(table).sort()).toEqual([...FAMILIES].sort());
    }
    expect([...FALLBACK_ORDER].sort()).toEqual(FAMILIES.filter((family) => family !== "pi" && family !== "grok" && family !== "cursor" && family !== "antigravity" && family !== "muse").sort());
  });

  it("fall back to every other family, most preferred first", () => {
    expect(fallbackFamilies("claude")).toEqual(["codex", "kimi", "copilot", "opencode"]);
    expect(fallbackFamilies("codex")).toEqual(["claude", "kimi", "copilot", "opencode"]);
    expect(fallbackFamilies("kimi")).toEqual(["claude", "codex", "copilot", "opencode"]);
    expect(fallbackFamilies("copilot")).toEqual(["claude", "codex", "kimi", "opencode"]);
    expect(fallbackFamilies("opencode")).toEqual(["claude", "codex", "kimi", "copilot"]);
    expect(fallbackFamilies("pi")).toEqual([]);
    expect(fallbackFamilies("grok")).toEqual([]);
    expect(fallbackFamilies("cursor")).toEqual([]);
    expect(fallbackFamilies("antigravity")).toEqual([]);
    expect(fallbackFamilies("muse")).toEqual([]);
  });

  it("keep the CLI login ids and read the older two-family defaults", () => {
    expect(MAIN_ACCOUNT_ID).toEqual({ claude: "claude-main", codex: "codex-main", kimi: "kimi-main", copilot: "copilot-main", opencode: "opencode-main", pi: "pi-main", grok: "grok-main", cursor: "cursor-main", antigravity: "antigravity-main", muse: "muse-main" });
    const { state, dropped } = salvageState({ version: 1, defaults: { claude: "claude-a", codex: null } });
    expect(dropped).toBe(false);
    expect(state.defaults).toEqual({ claude: "claude-a", codex: null });
  });
});
