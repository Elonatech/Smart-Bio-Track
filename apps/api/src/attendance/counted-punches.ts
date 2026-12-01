import { Prisma, PunchType, ReviewOutcome } from '@prisma/client';
import { refusalFor, type AttendanceState } from './attendance-state';

/**
 * Which punches count (Phase 4 M6, D7).
 *
 * A punch HR has REJECTED stays in the table — punches are append-only — but
 * stops counting: it is left out of the employee's state, today's view, the
 * day's summary and the end-of-day job. Every one of those reads punches
 * through this filter, so they can't disagree about what happened.
 *
 * Flagged punches with no ruling yet DO count (D2: borderline clock-ins are
 * counted and reviewed, not held back).
 */
export const COUNTED_PUNCH: Prisma.PunchEventWhereInput = {
  OR: [
    { review: { is: null } },
    { review: { is: { outcome: { not: ReviewOutcome.REJECTED } } } },
  ],
};

/**
 * Whether a day's punches, in time order, are a sequence the state machine
 * would have allowed — and if not, what's wrong. Null means fine.
 *
 * Used before HR rejects a punch (the rest must still make sense — a break
 * end with no break start would make the day's arithmetic meaningless) and
 * before HR accepts a refused attempt (it's slotted in at its original time).
 */
export function sequenceProblem(
  punches: readonly { type: PunchType; occurredAt: Date }[],
): string | null {
  const ordered = [...punches].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  let state: AttendanceState = 'NOT_STARTED';
  for (const p of ordered) {
    const refusal = refusalFor(state, p.type);
    if (refusal) {
      return `${LABEL[p.type]} at ${p.occurredAt.toISOString()} would not follow from the punches before it.`;
    }
    state = AFTER[p.type];
  }
  return null;
}

const AFTER: Record<PunchType, AttendanceState> = {
  CLOCK_IN: 'CLOCKED_IN',
  BREAK_END: 'CLOCKED_IN',
  BREAK_START: 'ON_BREAK',
  CLOCK_OUT: 'CLOCKED_OUT',
};

const LABEL: Record<PunchType, string> = {
  CLOCK_IN: 'The clock-in',
  CLOCK_OUT: 'The clock-out',
  BREAK_START: 'The break start',
  BREAK_END: 'The break end',
};
