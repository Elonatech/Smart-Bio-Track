"use client";

import { useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  CircleCheck,
  CircleMinus,
  CircleX,
  X,
} from "lucide-react";
import { useModalA11y } from "@/lib/useModalA11y";
import { extractErrorMessage } from "@/lib/api-client";

// Detail view for one flagged punch or refused attempt, and HR's ruling on
// it (Phase 4 M6: apps/api/src/reviews). A Team Lead's copy still shows the
// evidence, but its controls stay disabled: the API lets only HR Managers and
// Owners rule, and recommendations aren't recorded anywhere yet.
const NO_RECOMMENDATIONS_HINT =
  "Recommendations aren't recorded yet — HR makes the call.";

/**
 * PASS / WARN / FAIL as the engine judged them. SKIPPED is a check that
 * isn't active yet (app integrity, until the paid store accounts): shown
 * plainly as "not checked", never dressed up as a pass.
 */
export type SignalStatus = "PASS" | "WARN" | "FAIL" | "SKIPPED";

export interface PunchSignal {
  label: string;
  detail: string;
  status: SignalStatus;
}

export interface FlaggedPunch {
  id: string;
  /** Absent on the sample data some pages still show. */
  kind?: "FLAGGED_PUNCH" | "REFUSED_ATTEMPT";
  reference?: string;
  employeeName: string;
  timestamp: string;
  /** "Clock-in · Phone app · EMP-0042"; falls back to `department`. */
  subtitle?: string;
  department?: string;
  device?: string;
  deviceRegistered?: string;
  locationName?: string;
  reason: string;
  trustScore: number;
  // All three in metres — the geo-fence diagram maps them to a shared
  // pixel scale so they stay comparable. Absent when the punch had no
  // location, or was recorded before the engine kept the numbers.
  geoFenceRadius?: number;
  distanceFromCentre?: number;
  gpsAccuracy?: number;
  signals: PunchSignal[];
}

const SIGNAL_META: Record<
  SignalStatus,
  { icon: typeof CircleCheck; className: string }
> = {
  PASS: { icon: CircleCheck, className: "text-success" },
  WARN: { icon: AlertTriangle, className: "text-warning" },
  FAIL: { icon: CircleX, className: "text-alert" },
  SKIPPED: { icon: CircleMinus, className: "text-neutral" },
};

/** What a ruling sends; the page decides which API call it becomes. */
export type ReviewDecision = "UPHELD" | "REJECTED" | "ACCEPTED";

interface PunchReviewModalProps {
  punch: FlaggedPunch;
  onClose: () => void;
  // A Team Lead can only recommend — final rulings stay with HR, who the
  // audit trail holds accountable. Defaults to true (HR's Review Queue).
  canApprove?: boolean;
  /**
   * Records the ruling. Resolves on success (the page refreshes the queue and
   * closes the modal); rejects with the server's refusal, which is shown here
   * in its own words. Without it the controls stay disabled.
   */
  onDecide?: (decision: ReviewDecision, note: string) => Promise<void>;
}

export function PunchReviewModal({
  punch,
  onClose,
  canApprove = true,
  onDecide,
}: PunchReviewModalProps) {
  const [notes, setNotes] = useState("");
  const [showPassed, setShowPassed] = useState(false);
  const [submitting, setSubmitting] = useState<ReviewDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Split once rather than filtering three times in the markup. The
  // problems come first because that's the question the modal exists to
  // answer — the passed checks are reassurance, not the case.
  const concerns = punch.signals.filter(
    (s) => s.status === "WARN" || s.status === "FAIL"
  );
  const passed = punch.signals.filter(
    (s) => s.status === "PASS" || s.status === "SKIPPED"
  );

  // Every ruling writes an audit entry, and one with no reason is useless
  // to whoever reads it in a dispute — the server requires a note for all.
  const hasNote = notes.trim().length > 0;
  const canRule = canApprove && onDecide !== undefined;
  const isAttempt = punch.kind === "REFUSED_ATTEMPT";

  async function decide(decision: ReviewDecision) {
    if (!onDecide || !hasNote) return;
    setSubmitting(decision);
    setError(null);
    try {
      await onDecide(decision, notes.trim());
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(null);
    }
  }

  const disabledReason = !canApprove
    ? NO_RECOMMENDATIONS_HINT
    : !hasNote
      ? "Add a note explaining the decision."
      : undefined;

  useModalA11y(panelRef, onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="punch-review-title"
        tabIndex={-1}
        // Clicks inside must not bubble up to the backdrop's close
        // handler.
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-3xl max-h-[90dvh] flex flex-col bg-surface rounded-xl border border-neutral/20 outline-none"
      >
        {/* Header — stays put while the body scrolls */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-neutral/20 shrink-0">
          <div className="min-w-0">
            <h2
              id="punch-review-title"
              className="text-lg font-semibold text-heading truncate"
            >
              {isAttempt ? "Refused attempt" : "Flagged punch"}
              {punch.reference ? ` ${punch.reference}` : ""} —{" "}
              {punch.employeeName}
            </h2>
            <p className="text-[13px] text-neutral mt-1">
              {[
                punch.timestamp,
                punch.subtitle,
                punch.device &&
                  `${punch.device}${punch.deviceRegistered ? ` · registered ${punch.deviceRegistered}` : ""}`,
                punch.locationName,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-neutral hover:text-heading shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body — the only scrolling region */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {punch.geoFenceRadius !== undefined &&
            punch.distanceFromCentre !== undefined && (
              <GeoFenceDiagram
                radius={punch.geoFenceRadius}
                distance={punch.distanceFromCentre}
                // A missing fix is drawn as a dot; the reasons say why.
                accuracy={punch.gpsAccuracy ?? 0}
                locationName={punch.locationName}
              />
            )}

          <div className="mt-6">
            <TrustScoreBar score={punch.trustScore} />
          </div>

          {/* Why it was flagged, first and uncollapsed. */}
          <h3 className="mt-6 text-xs font-medium tracking-wide uppercase text-neutral border-b border-neutral/30 inline-block pb-0.5">
            {isAttempt ? "Why this was refused" : "Why this was flagged"}
          </h3>
          <ul className="mt-3 space-y-2.5">
            {concerns.map((signal) => (
              <SignalRow key={signal.label} signal={signal} />
            ))}
          </ul>

          {/* Reassurance, collapsed — it's not what the decision turns on. */}
          <button
            type="button"
            onClick={() => setShowPassed((prev) => !prev)}
            aria-expanded={showPassed}
            className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-neutral hover:text-heading"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform ${
                showPassed ? "rotate-180" : ""
              }`}
              strokeWidth={1.75}
            />
            Other checks ({passed.length})
          </button>

          {showPassed && (
            <ul className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5">
              {passed.map((signal) => (
                <SignalRow key={signal.label} signal={signal} />
              ))}
            </ul>
          )}

          <div className="mt-6">
            <label
              htmlFor="punch-review-notes"
              className="block text-sm font-medium text-heading mb-2"
            >
              Internal notes
            </label>
            <textarea
              id="punch-review-notes"
              rows={3}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="What did you check, and who confirmed it?"
              className="w-full rounded-md border border-neutral/40 px-3 py-2 text-sm text-heading bg-surface focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <p className="mt-1.5 text-[12px] text-neutral">
              Required for every decision — it is the answer if the employee
              later disputes it.
            </p>
            {error && (
              <p role="alert" className="mt-3 text-sm text-alert">
                {error}
              </p>
            )}
          </div>
        </div>

        {/* Footer — stays reachable no matter how long the body gets */}
        <div className="flex flex-wrap items-center justify-end gap-2 px-6 py-4 border-t border-neutral/20 shrink-0">
          {isAttempt ? (
            // A refused attempt can only be accepted — declining needs no
            // action; it simply stays refused.
            <>
              <p className="mr-auto text-[12px] text-neutral max-w-xs">
                Leave it to keep it refused. Accepting adds the punch at its
                original time, recorded in your name.
              </p>
              <button
                type="button"
                onClick={() => decide("ACCEPTED")}
                disabled={!canRule || !hasNote || submitting !== null}
                title={disabledReason}
                className="rounded-md bg-primary text-white px-4 py-2.5 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-primary"
              >
                {submitting === "ACCEPTED" ? "Accepting…" : "Accept"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => decide("REJECTED")}
                disabled={!canRule || !hasNote || submitting !== null}
                title={disabledReason}
                className="rounded-md bg-alert text-white px-4 py-2.5 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {submitting === "REJECTED"
                  ? "Rejecting…"
                  : canApprove
                    ? "Reject"
                    : "Recommend rejection"}
              </button>

              <button
                type="button"
                onClick={() => decide("UPHELD")}
                disabled={!canRule || !hasNote || submitting !== null}
                title={disabledReason}
                className="rounded-md bg-primary text-white px-4 py-2.5 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-primary"
              >
                {submitting === "UPHELD"
                  ? "Upholding…"
                  : canApprove
                    ? "Uphold"
                    : "Recommend upholding"}
              </button>
            </>
          )}

          {!canApprove && (
            <p className="basis-full text-[12px] text-neutral text-right mt-1">
              {NO_RECOMMENDATIONS_HINT}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function SignalRow({ signal }: { signal: PunchSignal }) {
  const { icon: Icon, className } = SIGNAL_META[signal.status];
  return (
    <li className="flex items-start gap-2.5">
      <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${className}`} strokeWidth={2} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-heading">{signal.label}</p>
        <p className="text-[12px] text-neutral">{signal.detail}</p>
      </div>
    </li>
  );
}

// The engine's score summarises the checks — it doesn't decide anything
// (Phase 4 D8: fixed rules decide, so "your score was 41" is never the
// answer to a dispute). So: the number, a plain bar, and no thresholds that
// would suggest otherwise.
function TrustScoreBar({ score }: { score: number }) {
  const tone =
    score >= 80 ? "bg-success" : score >= 50 ? "bg-warning" : "bg-alert";
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-xs font-medium tracking-wide uppercase text-neutral">
          Trust score
        </h3>
        <p className="text-[12px] text-neutral">
          A summary of the checks below — the checks decide.
        </p>
      </div>
      <div className="flex items-center gap-4 mt-2">
        <p className="text-[32px] leading-none font-semibold text-heading tabular-nums shrink-0">
          {score}
          <span className="text-sm font-normal text-neutral"> / 100</span>
        </p>
        <div
          className="flex-1 min-w-0 h-2.5 rounded-full bg-neutral/15 overflow-hidden"
          role="img"
          aria-label={`Trust score ${score} of 100`}
        >
          <div
            style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
            className={`h-full ${tone}`}
          />
        </div>
      </div>
    </div>
  );
}

// Two circles, not a map: the geo-fence, and the GPS error margin around
// where the punch was recorded. When the error circle spills outside the
// fence, that IS the ambiguity being judged — a tile map would look
// authoritative while showing less, and would need a provider and an API
// key besides.
function GeoFenceDiagram({
  radius,
  distance,
  accuracy,
  locationName,
}: {
  radius: number;
  distance: number;
  accuracy: number;
  locationName?: string;
}) {
  const VIEW_W = 640;
  const VIEW_H = 260;
  const cx = VIEW_W / 2;
  const cy = VIEW_H / 2;
  const MAX_RADIUS_PX = 104;

  // Everything shares one metres-to-pixels scale, chosen so the widest
  // feature (fence, or the far edge of the error circle) fits with a
  // little headroom.
  const widestMetres = Math.max(
    radius,
    distance + accuracy
  );
  const scale = MAX_RADIUS_PX / (widestMetres * 1.12);

  const fenceR = radius * scale;
  const errorR = accuracy * scale;
  // Offset along a diagonal purely so the two circles don't sit
  // concentric and unreadable when the distance is small.
  const angle = -Math.PI / 5;
  const punchX = cx + Math.cos(angle) * distance * scale;
  const punchY = cy + Math.sin(angle) * distance * scale;

  const errorEscapesFence =
    distance + accuracy > radius;

  return (
    <div>
      <div className="rounded-lg border border-neutral/20 bg-background overflow-hidden">
        <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="w-full">
          <defs>
            <pattern
              id="geo-grid"
              width="32"
              height="32"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 32 0 L 0 0 0 32"
                fill="none"
                strokeWidth="1"
                className="stroke-neutral/15"
              />
            </pattern>
          </defs>
          <rect width={VIEW_W} height={VIEW_H} fill="url(#geo-grid)" />

          {/* Geo-fence */}
          <circle
            cx={cx}
            cy={cy}
            r={fenceR}
            strokeWidth={2}
            className="fill-primary/10 stroke-primary"
          />
          <circle cx={cx} cy={cy} r={3} className="fill-primary" />

          {/* GPS error margin */}
          <circle
            cx={punchX}
            cy={punchY}
            r={errorR}
            strokeWidth={2}
            strokeDasharray="6 5"
            className={
              errorEscapesFence
                ? "fill-warning/10 stroke-warning"
                : "fill-success/10 stroke-success"
            }
          />

          {/* Recorded position */}
          <circle
            cx={punchX}
            cy={punchY}
            r={7}
            strokeWidth={3}
            className={
              errorEscapesFence
                ? "fill-warning stroke-surface"
                : "fill-success stroke-surface"
            }
          />
        </svg>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 mt-2.5">
        <LegendSwatch className="border-primary bg-primary/10" >
          Geo-fence · {radius} m radius
        </LegendSwatch>
        <LegendSwatch
          className={
            errorEscapesFence
              ? "border-warning bg-warning/10 border-dashed"
              : "border-success bg-success/10 border-dashed"
          }
        >
          GPS error · ±{accuracy} m
        </LegendSwatch>
        <span className="text-[12px] text-neutral">
          Recorded {distance} m from centre
        </span>
      </div>

      {errorEscapesFence && (
        <p className="text-[12px] text-warning mt-1.5">
          The error margin extends past the fence — the punch may have been
          taken outside {locationName ?? "the office"}.
        </p>
      )}
    </div>
  );
}

function LegendSwatch({
  className,
  children,
}: {
  className: string;
  children: React.ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-2 text-[12px] text-neutral">
      <span className={`h-3 w-3 rounded-full border-2 ${className}`} />
      {children}
    </span>
  );
}
