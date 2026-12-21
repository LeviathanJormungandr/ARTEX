"use client";

import { createContext, type ReactNode, useContext } from "react";

import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { POLL } from "@/lib/query/client";
import type { InterceptPending } from "@/lib/types";

const PendingApprovals = createContext<InterceptPending[]>([]);

// One timer for the authenticated layout, including when the sidebar is collapsed.
export function PendingApprovalsProvider({ children }: { children: ReactNode }) {
  const { data = [] } = useQuery({
    ...POLL,
    queryKey: ["interceptPending"],
    queryFn: api.interceptPending,
    refetchInterval: 5000,
    gcTime: 0,
  });
  return <PendingApprovals.Provider value={data}>{children}</PendingApprovals.Provider>;
}

export function usePendingApprovals() {
  return useContext(PendingApprovals);
}
