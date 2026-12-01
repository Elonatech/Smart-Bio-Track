"use client";

import { usePageHeader } from "@/app/components/dashboard/PageHeaderContext";
import { FlaggedPunchList } from "@/app/components/dashboard/FlaggedPunchList";
import { useToast } from "@/app/components/Toast";
import { extractErrorMessage } from "@/lib/api-client";
import {
  acceptAttempt,
  reviewPunch,
  toFlaggedPunch,
  useRefreshReviewQueue,
  useReviewQueue,
} from "@/lib/reviews";

// HR's review queue on the real API (Phase 4 M6): punches the Trust Score
// Engine counted but flagged, and attempts it refused, from the last 30 days.
// The server only returns items this person may rule on — never their own,
// and never a fellow HR Manager's — so nothing here filters by role.
//
// A Team Lead's Pending Exceptions page still shows sample data: the API
// doesn't let Team Leads rule, and recommendations aren't recorded yet.
export default function HRAdminReviewQueuePage() {
  usePageHeader(
    // Matches the sidebar label, and fits the phone header — the longer
    // "Attendance review queue" truncated at 375px.
    "Review queue",
    "Flagged and refused clock-ins awaiting your decision"
  );
  const toast = useToast();
  const { data, isPending, error } = useReviewQueue();
  const refresh = useRefreshReviewQueue();

  if (isPending) {
    return <p className="py-3 text-sm text-neutral">Loading the queue…</p>;
  }
  if (error) {
    return (
      <p role="alert" className="py-3 text-sm text-alert">
        {extractErrorMessage(error)}
      </p>
    );
  }

  const punches = data.items.map((item) => toFlaggedPunch(item, data.timeZone));

  return (
    <div>
      <FlaggedPunchList
        punches={punches}
        emptyMessage="Nothing to review. Every clock-in in the last 30 days cleared automatically."
        onDecide={async (punch, decision, note) => {
          if (decision === "ACCEPTED") {
            await acceptAttempt(punch.id, note);
            toast.success(`${punch.employeeName}'s attempt accepted.`);
          } else {
            await reviewPunch(punch.id, decision, note);
            toast.success(
              decision === "UPHELD"
                ? `${punch.employeeName}'s punch upheld.`
                : `${punch.employeeName}'s punch rejected — it no longer counts.`
            );
          }
          await refresh();
        }}
      />
    </div>
  );
}
