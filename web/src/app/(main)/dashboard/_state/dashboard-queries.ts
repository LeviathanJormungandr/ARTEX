import { queryOptions } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { POLL } from "@/lib/query/client";
import { queryKeys } from "@/lib/query/keys";

const fast = { ...POLL, refetchInterval: 5000 };
const slow = { ...POLL, refetchInterval: 15000 };

export function dashboardQueries(company?: string) {
  return {
    tasks: queryOptions({ ...fast, queryKey: ["dashboard", "tasks"], queryFn: async () => (await api.tasks()).tasks }),
    findings: queryOptions({
      ...fast,
      queryKey: ["dashboard", "findings", company],
      queryFn: () => api.dashboardFindings(company),
    }),
    stats: queryOptions({ ...fast, queryKey: ["dashboard", "stats"], queryFn: () => api.stats() }),
    settings: queryOptions({ ...fast, queryKey: queryKeys.settings(), queryFn: api.settings }),
    activity: queryOptions({
      ...fast,
      queryKey: ["dashboard", "activity"],
      queryFn: async () => (await api.activity(undefined, { limit: 30 })).items,
    }),
    conversations: queryOptions({
      ...fast,
      queryKey: ["dashboard", "conversationTokens"],
      queryFn: api.conversationTokens,
    }),
    traffic: queryOptions({
      ...slow,
      queryKey: ["dashboard", "traffic"],
      queryFn: async () => (await api.traffic(0, 50)).exchanges ?? [],
    }),
    assets: queryOptions({ ...slow, queryKey: ["dashboard", "assets"], queryFn: () => api.assetCounts() }),
    tools: queryOptions({ ...slow, queryKey: queryKeys.tools(), queryFn: api.tools }),
    profiles: queryOptions({ ...slow, queryKey: queryKeys.llmProfiles(), queryFn: api.llmProfiles }),
    usage: queryOptions({ ...slow, queryKey: ["dashboard", "usage"], queryFn: () => api.usageStats(365) }),
  };
}
