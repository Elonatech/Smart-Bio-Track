import { PunchType } from '@prisma/client';
import { sequenceProblem } from './counted-punches';

const at = (hhmm: string) => new Date(`2026-11-30T${hhmm}:00Z`);
const p = (type: PunchType, hhmm: string) => ({ type, occurredAt: at(hhmm) });
const { CLOCK_IN, CLOCK_OUT, BREAK_START, BREAK_END } = PunchType;

describe('sequenceProblem', () => {
  it('accepts an ordinary day, with two sessions', () => {
    expect(
      sequenceProblem([
        p(CLOCK_IN, '08:00'),
        p(BREAK_START, '12:00'),
        p(BREAK_END, '13:00'),
        p(CLOCK_OUT, '15:00'),
        p(CLOCK_IN, '16:00'),
        p(CLOCK_OUT, '17:00'),
      ]),
    ).toBeNull();
  });

  it('accepts an empty day and an open one', () => {
    expect(sequenceProblem([])).toBeNull();
    expect(sequenceProblem([p(CLOCK_IN, '08:00')])).toBeNull();
  });

  it('judges by time, not by the order given', () => {
    expect(
      sequenceProblem([p(CLOCK_OUT, '17:00'), p(CLOCK_IN, '08:00')]),
    ).toBeNull();
  });

  it('refuses a break end left without its break start', () => {
    expect(
      sequenceProblem([p(CLOCK_IN, '08:00'), p(BREAK_END, '13:00')]),
    ).toMatch(/break end/);
  });

  it('refuses a day that starts with anything but a clock-in', () => {
    expect(sequenceProblem([p(CLOCK_OUT, '17:00')])).toMatch(/clock-out/);
  });

  it('refuses two clock-ins in a row', () => {
    expect(
      sequenceProblem([p(CLOCK_IN, '08:00'), p(CLOCK_IN, '09:00')]),
    ).toMatch(/clock-in/);
  });
});
