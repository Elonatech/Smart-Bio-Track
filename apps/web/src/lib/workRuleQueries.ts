import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchWorkRules, type WorkRule } from "@/lib/workRules";

// The organisation's work rules, cached (see lib/queryClient.ts). Time
// Regulation and the Branches cards read the same entry, so a rule renamed
// or deleted on one page is already right on the other.

const WORK_RULES_KEY = ["workRules"] as const;

/** GET /work-rules, cached. */
export function useWorkRules() {
  return useQuery({ queryKey: WORK_RULES_KEY, queryFn: fetchWorkRules });
}

/** Re-reads the rules — call after any change, or a refusal. */
export function useRefreshWorkRules(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: WORK_RULES_KEY }),
    [queryClient]
  );
}

/**
 * Drops a rule from the cached list straight away — for an instant
 * (optimistic) delete. The re-read that follows replaces it with the
 * server's answer, which puts the rule back if the delete was refused.
 */
export function useRemoveWorkRuleLocally(): (id: string) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (id: string) => {
      // A read already in flight would land after this and undo it.
      void queryClient.cancelQueries({ queryKey: WORK_RULES_KEY });
      queryClient.setQueryData<WorkRule[]>(WORK_RULES_KEY, (current) =>
        current?.filter((rule) => rule.id !== id)
      );
    },
    [queryClient]
  );
}
