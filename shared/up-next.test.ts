import { describe, expect, it } from "vitest";
import type { AccountView, Usage, UsageWindow } from "./model";
import { compareUpNext, UP_NEXT_LINES, upNextOrder, upNextRank } from "./up-next";

const NOW = Date.parse("2026-10-29T12:00:00Z");
const inHours = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

function usage(...windows: UsageWindow[]): Usage {
  return { fetchedAt: new Date(NOW).toISOString(), windows, error: null, cached: false, resets: null, credits: null };
}
const fiveHour = (usedPercent: number, hours = 4): UsageWindow => ({ id: "five_hour", label: "5-hour", usedPercent, resetsAt: inHours(hours) });
const weekly = (usedPercent: number, hours: number): UsageWindow => ({ id: "seven_day", label: "Weekly", usedPercent, resetsAt: inHours(hours) });

describe("upNextRank", () => {
  it("puts quota that resets soonest first, even when the account is more used", () => {
    // 97% of a week left that resets in 32h beats 89% left that resets in 94h.
    const soon = upNextRank(usage(fiveHour(18), weekly(3, 32)), NOW);
    const later = upNextRank(usage(fiveHour(0), weekly(11, 94)), NOW);
    expect(soon.perHour).toBe(3);
    expect(later.perHour).toBe(0.9);
    expect(compareUpNext(soon, later)).toBeLessThan(0);
  });

  it("judges the busiest long window, not a quiet per-model one", () => {
    const rank = upNextRank(usage(weekly(63, 37), { id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 0, resetsAt: inHours(37) }), NOW);
    expect(rank.limit?.label).toBe("Weekly");
    expect(rank.perHour).toBe(1);
  });

  it("leaves an account with a full per-model window its room for the rest", () => {
    const rank = upNextRank(usage(weekly(63, 37), { id: "seven_day_fable", label: "Weekly · Fable", usedPercent: 100, resetsAt: inHours(90) }), NOW);
    expect(rank.tier).toBe(0);
    expect(rank.limit?.label).toBe("Weekly");
  });

  it("sends an account at a switch line last, after one with no reading", () => {
    const cramped = upNextRank(usage(fiveHour(85), weekly(0, 2)), NOW);
    const unknown = upNextRank(null, NOW);
    const roomy = upNextRank(usage(fiveHour(10), weekly(50, 100)), NOW);
    expect([cramped, unknown, roomy].sort(compareUpNext)).toEqual([roomy, unknown, cramped]);
  });

  it("uses the caller's lines", () => {
    expect(upNextRank(usage(fiveHour(75), weekly(0, 50)), NOW, { short: 70, long: 95 }).tier).toBe(2);
    expect(upNextRank(usage(fiveHour(75), weekly(0, 50)), NOW).tier).toBe(0);
  });

  it("ranks a plan with only a 5-hour window by what it has left", () => {
    expect(compareUpNext(upNextRank(usage(fiveHour(20)), NOW), upNextRank(usage(fiveHour(60)), NOW))).toBeLessThan(0);
  });
});

function view(id: string, weeklyUsed: number, resetsInHours: number, patch: Partial<AccountView> = {}): AccountView {
  return {
    id,
    family: "claude",
    label: id,
    kind: "managed",
    auth: "subscription",
    api: null,
    apiEditable: false,
    proxy: null,
    proxyEditable: false,
    proxyBlocked: null,
    inheritedProxy: null,
    proxyFile: null,
    proxyFollowers: [],
    launcher: null,
    egress: null,
    externalHome: false,
    moving: null,
    email: null,
    plan: null,
    organization: null,
    status: "ready",
    disabled: false,
    isDefault: false,
    limitedUntil: null,
    usage: usage(fiveHour(0), weekly(weeklyUsed, resetsInHours)),
    agentCount: 0,
    home: null,
    projects: [],
    azure: null,
    bedrock: null,
    apiError: null,
    pace: null,
    sessionsShared: null,
    ...patch,
  };
}

describe("upNextOrder", () => {
  // The worked example: the default has 89% of a week left resetting in 94h, the spare 97% in 32h.
  const team = view("claude-team", 11, 94, { isDefault: true });
  const max = view("claude-max", 3, 32);
  const roles = (rows: ReturnType<typeof upNextOrder>) => rows.map(({ account, role }) => [account.id, role]);
  const SPREAD = { balanceNewAgents: true, autoSwitch: true };
  const DEFAULT_FIRST = { balanceNewAgents: false, autoSwitch: true };

  it("sends new agents and switches to the top when new agents are spread", () => {
    expect(roles(upNextOrder([team, max], NOW, undefined, SPREAD))).toEqual([
      ["claude-max", "here"],
      ["claude-team", null],
    ]);
  });

  it("puts the server's paced pick on top while new agents are spread, and ignores it otherwise", () => {
    // By spare quota alone the spare account leads, but pacing sends new agents to the default.
    expect(roles(upNextOrder([team, max], NOW, undefined, { ...SPREAD, paced: "claude-team" }))).toEqual([
      ["claude-team", "here"],
      ["claude-max", null],
    ]);
    expect(roles(upNextOrder([team, max], NOW, undefined, { ...DEFAULT_FIRST, paced: "claude-team" }))).toEqual([
      ["claude-max", "switch"],
      ["claude-team", "start"],
    ]);
  });

  it("starts new agents on the default when they aren't spread, and switches to the top", () => {
    expect(roles(upNextOrder([team, max], NOW, undefined, DEFAULT_FIRST))).toEqual([
      ["claude-max", "switch"],
      ["claude-team", "start"],
    ]);
  });

  it("starts new agents on an Antigravity gateway chosen as the default even while they are spread", () => {
    const google = view("antigravity-google", 0, 32, { family: "antigravity" });
    const gateway = view("antigravity-gateway", 0, 32, { family: "antigravity", auth: "api", isDefault: true });
    expect(roles(upNextOrder([google, gateway], NOW, undefined, SPREAD))).toEqual([
      ["antigravity-google", "switch"],
      ["antigravity-gateway", "start"],
    ]);
  });

  it("follows the user's order before spare quota, with a full account after every open one", () => {
    const first = { ...team, priority: 1 };
    expect(roles(upNextOrder([max, first], NOW, undefined, SPREAD))).toEqual([
      ["claude-team", "here"],
      ["claude-max", null],
    ]);
    const full = view("claude-full", 100, 10, { priority: 1 });
    expect(roles(upNextOrder([full, max], NOW, undefined, SPREAD))).toEqual([
      ["claude-max", "here"],
      ["claude-full", null],
    ]);
  });

  it("sends new agents past a numbered account at its switch line, as routing does", () => {
    const first = view("claude-first", 10, 94, { priority: 1, usage: usage(fiveHour(82, 2), weekly(10, 94)) });
    const room = view("claude-room", 10, 94, { usage: usage(fiveHour(10, 2), weekly(10, 94)) });
    expect(roles(upNextOrder([first, room], NOW, UP_NEXT_LINES, SPREAD))).toEqual([
      ["claude-first", null],
      ["claude-room", "here"],
    ]);
    expect(roles(upNextOrder([first, room], NOW, undefined, SPREAD))).toEqual([
      ["claude-first", "here"],
      ["claude-room", null],
    ]);
  });

  it("names the server's pick at its switch line when no account has room to take new agents from it", () => {
    const first = view("claude-first", 10, 94, { priority: 1, usage: usage(fiveHour(82, 2), weekly(10, 94)) });
    const near = view("claude-near", 10, 94, { usage: usage(fiveHour(75, 2), weekly(10, 94)) });
    expect(roles(upNextOrder([first, near], NOW, UP_NEXT_LINES, { ...SPREAD, paced: "claude-first" }))).toEqual([
      ["claude-first", "here"],
      ["claude-near", null],
    ]);
  });

  it("starts new agents on the first number when the default is out, even at its switch line", () => {
    const out = view("claude-out", 10, 94, { isDefault: true, status: "limited" });
    const first = view("claude-first", 10, 94, { priority: 1, usage: usage(fiveHour(82, 2), weekly(10, 94)) });
    const room = view("claude-room", 10, 94, { usage: usage(fiveHour(10, 2), weekly(10, 94)) });
    expect(roles(upNextOrder([out, first, room], NOW, UP_NEXT_LINES, DEFAULT_FIRST)).slice(0, 2)).toEqual([
      ["claude-first", "here"],
      ["claude-room", null],
    ]);
  });

  it("lists an account kept for a project after the shared ones and never on top", () => {
    const kept = view("claude-kept", 0, 2, { projects: [{ projectId: "p1", name: "Gaz" }] });
    const out = view("claude-out", 0, 1, { status: "limited" });
    expect(roles(upNextOrder([out, kept, team, max], NOW, undefined, SPREAD))).toEqual([
      ["claude-max", "here"],
      ["claude-team", null],
      ["claude-kept", "project"],
      ["claude-out", null],
    ]);
  });

  it("starts new agents off a default that switch early finds nearly full", () => {
    // 85% of the 5-hour window is past switch early's 80% line, so routing skips the default.
    const full = { ...team, usage: usage(fiveHour(85), weekly(11, 94)) };
    expect(roles(upNextOrder([full, max], NOW, { short: 80, long: 95 }, DEFAULT_FIRST))).toEqual([
      ["claude-max", "here"],
      ["claude-team", null],
    ]);
  });

  it("names no start when new agents stay on a limited default because switching is off", () => {
    const out = { ...team, status: "limited" as const };
    expect(roles(upNextOrder([out, max], NOW, undefined, { balanceNewAgents: false, autoSwitch: false }))).toEqual([
      ["claude-max", "switch"],
      ["claude-team", null],
    ]);
  });

  it("never picks a Claude API account, which routing only uses when it is picked", () => {
    // The subscription is past the 95% weekly line (tier 2); the API key has no reading (tier 1).
    const sub = view("claude-sub", 96, 50);
    const api = view("claude-api", 0, 0, { auth: "api", usage: null });
    expect(roles(upNextOrder([api, sub], NOW, undefined, SPREAD))).toEqual([
      ["claude-sub", "here"],
      ["claude-api", null],
    ]);
    expect(roles(upNextOrder([api, sub], NOW, undefined, DEFAULT_FIRST))).toEqual([
      ["claude-sub", "here"],
      ["claude-api", null],
    ]);
  });

  it("never picks a ChatGPT login on an OpenAI API key, which routing only uses when it is picked", () => {
    const sub = view("codex-sub", 96, 50, { family: "codex" });
    const key = view("codex-cli", 0, 0, { family: "codex", kind: "main", plan: "API key", usage: null });
    expect(roles(upNextOrder([key, sub], NOW, undefined, SPREAD))).toEqual([
      ["codex-sub", "here"],
      ["codex-cli", null],
    ]);
    expect(roles(upNextOrder([key, sub], NOW, undefined, DEFAULT_FIRST))).toEqual([
      ["codex-sub", "here"],
      ["codex-cli", null],
    ]);
  });

  it("starts new agents on an API default when they aren't spread, as routing does", () => {
    const sub = view("claude-sub", 10, 50);
    const api = view("claude-api", 0, 0, { auth: "api", usage: null, isDefault: true });
    expect(roles(upNextOrder([api, sub], NOW, undefined, DEFAULT_FIRST))).toEqual([
      ["claude-sub", "switch"],
      ["claude-api", "start"],
    ]);
  });
});
