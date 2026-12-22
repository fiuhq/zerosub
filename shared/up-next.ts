import { capsAccount } from "./format";
import { onCodexApiKey, type AccountView, type Usage, type UsageWindow } from "./model";

/**
 * Up next: the order agents are given accounts in, after the user's own order (see `upNextOrder`).
 * Quota a window doesn't use before it resets is lost, so an account whose spare long-window quota
 * runs out soonest goes first. An account at a switch line goes last, and one with no reading sits
 * between the two.
 */
export interface UpNextLines {
  short: number;
  long: number;
}

/** The switch-early defaults, used where the caller has no lines of its own. */
export const UP_NEXT_LINES: UpNextLines = { short: 80, long: 95 };

/** A window with no reset time is assumed to refill within a week. */
const UNKNOWN_RESET_HOURS = 168;

export interface UpNextRank {
  /** 0: room on every window. 1: no reading. 2: a window is at or over its line. */
  tier: 0 | 1 | 2;
  /** Percent of the binding window that goes unused per hour from now until it resets, to one decimal. */
  perHour: number;
  /** The window `perHour` was read from. */
  limit: UsageWindow | null;
}

export function isLongWindow(window: UsageWindow): boolean {
  return /week|seven|month|day/i.test(`${window.id} ${window.label}`);
}

function hoursLeft(window: UsageWindow, now: number): number {
  const at = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  if (!Number.isFinite(at)) return UNKNOWN_RESET_HOURS;
  return Math.max((at - now) / 3_600_000, 1 / 60);
}

export function upNextRank(usage: Usage | null | undefined, now: number, lines: UpNextLines = UP_NEXT_LINES): UpNextRank {
  // Only the windows that stop the whole account count: a full "Weekly · Opus" leaves room for the rest.
  // A window whose reset has passed since the reading starts again empty, until it's read again.
  const windows = (usage?.windows ?? [])
    .filter(capsAccount)
    .map((window) => (window.resetsAt && Date.parse(window.resetsAt) <= now ? { ...window, usedPercent: 0, resetsAt: null } : window));
  if (windows.length === 0) return { tier: 1, perHour: 0, limit: null };
  const cramped = windows.some((window) => window.usedPercent >= (isLongWindow(window) ? lines.long : lines.short));
  // The long windows are the budget; an account with none (a 5-hour-only plan) is judged on what it has.
  const long = windows.filter(isLongWindow);
  let binding: UsageWindow | null = null;
  let perHour = Infinity;
  for (const window of long.length > 0 ? long : windows) {
    const rate = Math.max(0, 100 - window.usedPercent) / hoursLeft(window, now);
    if (rate < perHour) {
      perHour = rate;
      binding = window;
    }
  }
  return { tier: cramped ? 2 : 0, perHour: Math.round(perHour * 10) / 10, limit: binding };
}

/** Negative when `a` goes before `b`; 0 when Up next can't tell them apart. */
export function compareUpNext(a: UpNextRank, b: UpNextRank): number {
  return a.tier - b.tier || b.perHour - a.perHour;
}

export const usable = (account: AccountView) => account.status === "ready" || account.status === "checking";

/** Routing may put agents here by itself (server/routing.ts `canStandIn`): usable and not billed per use. */
export const routable = (account: AccountView) => usable(account) && account.auth !== "api" && !onCodexApiKey(account);

/**
 * What a row says about routing. here: new agents and switches both go there. start: new agents
 * start there, on the default. switch: the next switch goes there. project: kept for its projects.
 */
export type UpNextRole = "here" | "start" | "switch" | "project" | null;

/** `AccountView.priority` of an account without one: after every numbered account. */
const UNNUMBERED = 10;

/**
 * The family's accounts in the order agents are given them (server/routing.ts `mostAvailable`):
 * the user's order (`AccountView.priority`) first, then Up next, the default and the CLI login, with
 * an account whose window is full after all of them. Accounts kept for a project come after the
 * shared ones, since agents of other projects never go there; accounts nothing is routed to come last.
 * `paced` is the server's own pick for spread new agents (`StateView.pacedNext`), which also counts
 * pending agents and the 5-hour gate; it goes on top while new agents are spread.
 */
export function upNextOrder(
  accounts: AccountView[],
  now: number,
  lines: UpNextLines | undefined,
  { balanceNewAgents, autoSwitch, paced }: { balanceNewAgents: boolean; autoSwitch: boolean; paced?: string },
): { account: AccountView; rank: UpNextRank; role: UpNextRole }[] {
  const kept = (account: AccountView) => account.projects.length > 0;
  const full = (account: AccountView) =>
    (account.usage?.windows ?? []).some((window) => capsAccount(window) && window.usedPercent >= 100 && !(window.resetsAt && Date.parse(window.resetsAt) <= now));
  const ranked = accounts.map((account) => ({ account, rank: upNextRank(account.usage, now, lines) }));
  const open = ranked
    .filter(({ account }) => routable(account))
    .sort(
      (a, b) =>
        Number(full(a.account)) - Number(full(b.account)) ||
        (a.account.priority ?? UNNUMBERED) - (b.account.priority ?? UNNUMBERED) ||
        compareUpNext(a.rank, b.rank) ||
        Number(b.account.isDefault) - Number(a.account.isDefault) ||
        Number(b.account.kind === "main") - Number(a.account.kind === "main"),
    );
  if (balanceNewAgents && paced) open.sort((a, b) => Number(b.account.id === paced) - Number(a.account.id === paced));
  const shared = open.filter(({ account }) => !kept(account));
  const defaultDown = accounts.some((account) => account.isDefault && !usable(account));
  // Switch early sends agents past an account at its line, even one the user's order puts first. Not
  // when the server named its pick, nor when routing is replacing a default that can't take agents.
  const skipsLine = autoSwitch && lines && !(balanceNewAgents ? paced : defaultDown);
  const top = (shared.find(({ rank }) => !(skipsLine && rank.tier === 2)) ?? shared[0])?.account;
  const home = ranked.find(({ account, rank }) => account.isDefault && usable(account) && !kept(account) && !(lines && rank.tier === 2))?.account;
  const stuck = !autoSwitch && accounts.some((account) => account.isDefault && account.status === "limited");
  const gatewayDefault = home?.family === "antigravity" && home.auth === "api";
  const start = balanceNewAgents && !gatewayDefault ? (top ?? home) : stuck ? undefined : (home ?? top);
  const role = (account: AccountView): UpNextRole =>
    kept(account) ? "project" : account === start ? (start === top ? "here" : "start") : account === top ? "switch" : null;
  return [...shared, ...open.filter(({ account }) => kept(account)), ...ranked.filter(({ account }) => !routable(account))].map((row) => ({
    ...row,
    role: role(row.account),
  }));
}
