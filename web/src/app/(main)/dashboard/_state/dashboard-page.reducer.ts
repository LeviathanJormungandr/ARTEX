import { mergePatch } from "@/lib/reducers/slice";

export type TokenVersion = "old" | "new";
export type TokenTab = number | null | "all";
export type TokenDays = 7 | 30 | 90 | 180 | 365;

export type TokenView = {
  /** Data source: old = activity (task.tokens + conversations), new = the llm_usage metering ledger. */
  version: TokenVersion;
  tab: TokenTab;
  days: TokenDays;
};

export const initialDashboardPageState: TokenView = { version: "old", tab: "all", days: 30 };

export function dashboardPageReducer(
  state: TokenView,
  action: { type: "tokenViewChanged"; patch: Partial<TokenView> },
) {
  return mergePatch(state, action.patch);
}
