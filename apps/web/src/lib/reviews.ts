import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { appClient } from "@/lib/api-client";
import type {
  FlaggedPunch,
  PunchSignal,
  SignalStatus,
} from "@/app/components/dashboard/PunchReviewModal";

// HR's review queue on the real API (apps/api/src/reviews, Phase 4 M6).
// Shapes mirror reviews.service.ts `present()` and the Trust Score Engine's
// Signal (apps/api/src/trust/trust-engine.ts).

export type QueueItemKind = "FLAGGED_PUNCH" | "REFUSED_ATTEMPT";
export type PunchType = "CLOCK_IN" | "CLOCK_OUT" | "BREAK_START" | "BREAK_END";

export interface EngineSignal {
  signal: string;
  result: "PASS" | "WEAK" | "FAIL" | "NOT_CHECKED";
  reason: string;
  facts?: {
    office: string;
    distanceMeters: number;
    radiusMeters: number;
    accuracyMeters: number | null;
  };
}

export interface QueueItem {
  kind: QueueItemKind;
  id: string;
  type: PunchType;
  occurredAt: string;
  workDate: string;
  source: "WEB" | "MOBILE" | "HR";
  trustScore: number | null;
  reasons: EngineSignal[] | null;
  location: {
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
  } | null;
  user: { id: string; name: string; employeeId: string };
}

export interface ReviewQueue {
  from: string;
  to: string;
  timeZone: string;
  items: QueueItem[];
}

const QUEUE_KEY = ["reviews", "queue"] as const;

/** GET /reviews/queue — the last 30 days, items this person may rule on. */
export function useReviewQueue() {
  return useQuery({
    queryKey: QUEUE_KEY,
    queryFn: () =>
      appClient.get<ReviewQueue>("/reviews/queue").then((res) => res.data),
  });
}

/** Re-reads the queue — after a ruling, the item has left it. */
export function useRefreshReviewQueue(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: QUEUE_KEY }),
    [queryClient]
  );
}

/** Uphold or reject a flagged punch. The note is required by the server. */
export async function reviewPunch(
  punchId: string,
  outcome: "UPHELD" | "REJECTED",
  note: string
): Promise<void> {
  await appClient.post(`/reviews/punches/${punchId}`, { outcome, note });
}

/** Accept a refused attempt: the server creates an HR punch at its time. */
export async function acceptAttempt(attemptId: string, note: string): Promise<void> {
  await appClient.post(`/reviews/attempts/${attemptId}/accept`, { note });
}

const SIGNAL_LABEL: Record<string, string> = {
  device: "Registered phone",
  replay: "One-time code",
  integrity: "App integrity",
  geofence: "Office location",
  network: "Office network",
  velocity: "Travel since last punch",
  web: "Recorded on the website",
  overtimeOffsite: "Overtime away from the office",
  review: "HR review",
};

const STATUS: Record<EngineSignal["result"], SignalStatus> = {
  PASS: "PASS",
  WEAK: "WARN",
  FAIL: "FAIL",
  NOT_CHECKED: "SKIPPED",
};

const PUNCH_LABEL: Record<PunchType, string> = {
  CLOCK_IN: "Clock-in",
  CLOCK_OUT: "Clock-out",
  BREAK_START: "Break start",
  BREAK_END: "Break end",
};

const SOURCE_LABEL: Record<QueueItem["source"], string> = {
  WEB: "Website",
  MOBILE: "Phone app",
  HR: "Added by HR",
};

/**
 * A queue item in the shape the list and review modal draw. Times are shown
 * in the organisation's zone (decision 1.1), as everywhere else.
 */
export function toFlaggedPunch(item: QueueItem, timeZone: string): FlaggedPunch {
  const reasons = item.reasons ?? [];
  const signals: PunchSignal[] = reasons.map((r) => ({
    label: SIGNAL_LABEL[r.signal] ?? r.signal,
    detail: r.reason,
    status: STATUS[r.result] ?? "WARN",
  }));
  const fence = reasons.find((r) => r.signal === "geofence")?.facts;
  // The headline reason: the most serious concern, as the engine worded it.
  const headline =
    reasons.find((r) => r.result === "FAIL") ??
    reasons.find((r) => r.result === "WEAK");

  return {
    id: item.id,
    kind: item.kind,
    employeeName: item.user.name,
    subtitle: `${PUNCH_LABEL[item.type]} · ${SOURCE_LABEL[item.source]} · ${item.user.employeeId}`,
    timestamp: formatInZone(item.occurredAt, timeZone),
    locationName: fence?.office,
    reason: headline?.reason ?? "Flagged for review.",
    trustScore: item.trustScore ?? 0,
    geoFenceRadius: fence?.radiusMeters,
    distanceFromCentre: fence?.distanceMeters,
    gpsAccuracy: fence?.accuracyMeters ?? undefined,
    signals,
  };
}

function formatInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}
