/**
 * @jest-environment jsdom
 */
import ReviewQueuePage from "./page";
import { appClient } from "@/lib/api-client";
import { renderWithProviders, signInAs, screen, waitFor, within } from "@/test/render";
import userEvent from "@testing-library/user-event";

/**
 * HR's review queue on the real /reviews API (Phase 4 M6). Worth pinning:
 * what each ruling sends, that nothing goes without a note, that the server's
 * refusal reaches HR in its own words, and that "not checked" is never shown
 * as a concern or a pass.
 */

jest.mock("@/lib/api-client", () => ({
  appClient: { get: jest.fn(), post: jest.fn() },
  extractErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : "Something went wrong",
}));

const success = jest.fn();
jest.mock("@/app/components/Toast", () => ({
  useToast: () => ({ success, error: jest.fn(), info: jest.fn() }),
}));

const mockGet = appClient.get as jest.Mock;
const mockPost = appClient.post as jest.Mock;

const FLAGGED = {
  kind: "FLAGGED_PUNCH",
  id: "p1",
  type: "CLOCK_IN",
  occurredAt: "2026-12-01T07:58:00.000Z",
  workDate: "2026-12-01",
  source: "MOBILE",
  trustScore: 85,
  reasons: [
    { signal: "device", result: "PASS", reason: "Signed by your registered phone after biometric unlock." },
    { signal: "integrity", result: "NOT_CHECKED", reason: "App integrity checks are not active yet." },
    {
      signal: "geofence",
      result: "WEAK",
      reason: "Just outside the fence: 112 m from Ibadan HQ (fence 100 m).",
      facts: { office: "Ibadan HQ", distanceMeters: 112, radiusMeters: 100, accuracyMeters: 18 },
    },
  ],
  location: { latitude: 7.381, longitude: 3.94, accuracyMeters: 18 },
  user: { id: "u1", name: "Ada Obi", employeeId: "EMP-0001" },
};

const REFUSED = {
  kind: "REFUSED_ATTEMPT",
  id: "a1",
  type: "CLOCK_IN",
  occurredAt: "2026-12-01T08:10:00.000Z",
  workDate: "2026-12-01",
  source: "MOBILE",
  trustScore: 45,
  reasons: [
    {
      signal: "geofence",
      result: "FAIL",
      reason: "Outside the fence: 1994 m from Ibadan HQ (fence 100 m).",
      facts: { office: "Ibadan HQ", distanceMeters: 1994, radiusMeters: 100, accuracyMeters: 10 },
    },
    { signal: "network", result: "FAIL", reason: "Not on an office network." },
  ],
  location: { latitude: 7.398, longitude: 3.94, accuracyMeters: 10 },
  user: { id: "u2", name: "Bayo Ade", employeeId: "EMP-0002" },
};

const queue = (items: object[]) => ({
  data: { from: "2026-11-02", to: "2026-12-01", timeZone: "Africa/Lagos", items },
});

beforeEach(() => {
  jest.clearAllMocks();
  signInAs("HR_ADMIN");
  mockGet.mockResolvedValue(queue([FLAGGED, REFUSED]));
  mockPost.mockResolvedValue({ data: {} });
});

async function openReview(name: string) {
  const row = (await screen.findByText(name)).closest("div.flex.flex-wrap") as HTMLElement;
  await userEvent.click(within(row).getByRole("button", { name: "Review" }));
  return screen.getByRole("dialog");
}

it("lists flagged punches and refused attempts with the engine's headline reason", async () => {
  renderWithProviders(<ReviewQueuePage />);

  expect(await screen.findByText("Ada Obi")).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledWith("/reviews/queue");
  expect(screen.getByText("Bayo Ade")).toBeInTheDocument();
  expect(screen.getByText("Flagged")).toBeInTheDocument();
  expect(screen.getByText("Refused")).toBeInTheDocument();
  expect(screen.getByText(/Just outside the fence: 112 m/)).toBeInTheDocument();
  // In the organisation's zone: 07:58 UTC is 08:58 in Lagos.
  expect(screen.getByText(/08:58 · Clock-in · Phone app · EMP-0001/)).toBeInTheDocument();
});

it("upholds a flagged punch only with a note, and refreshes the queue", async () => {
  renderWithProviders(<ReviewQueuePage />);
  const dialog = await openReview("Ada Obi");

  const uphold = within(dialog).getByRole("button", { name: "Uphold" });
  expect(uphold).toBeDisabled();

  await userEvent.type(within(dialog).getByLabelText("Internal notes"), "Seen at the gate by security");
  await userEvent.click(uphold);

  expect(mockPost).toHaveBeenCalledWith("/reviews/punches/p1", {
    outcome: "UPHELD",
    note: "Seen at the gate by security",
  });
  await waitFor(() => expect(success).toHaveBeenCalledWith("Ada Obi's punch upheld."));
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("rejects a flagged punch", async () => {
  renderWithProviders(<ReviewQueuePage />);
  const dialog = await openReview("Ada Obi");

  await userEvent.type(within(dialog).getByLabelText("Internal notes"), "Was at home");
  await userEvent.click(within(dialog).getByRole("button", { name: "Reject" }));

  expect(mockPost).toHaveBeenCalledWith("/reviews/punches/p1", {
    outcome: "REJECTED",
    note: "Was at home",
  });
});

it("offers only Accept on a refused attempt", async () => {
  renderWithProviders(<ReviewQueuePage />);
  const dialog = await openReview("Bayo Ade");

  expect(within(dialog).getByText("Why this was refused")).toBeInTheDocument();
  expect(within(dialog).queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();
  await userEvent.type(within(dialog).getByLabelText("Internal notes"), "GPS was wrong");
  await userEvent.click(within(dialog).getByRole("button", { name: "Accept" }));

  expect(mockPost).toHaveBeenCalledWith("/reviews/attempts/a1/accept", { note: "GPS was wrong" });
});

it("shows the server's refusal in its own words and keeps the modal open", async () => {
  mockPost.mockRejectedValueOnce(
    new Error("Rejecting this punch would leave the day inconsistent: Review the later punches first.")
  );
  renderWithProviders(<ReviewQueuePage />);
  const dialog = await openReview("Ada Obi");

  await userEvent.type(within(dialog).getByLabelText("Internal notes"), "x");
  await userEvent.click(within(dialog).getByRole("button", { name: "Reject" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/would leave the day inconsistent/);
  expect(success).not.toHaveBeenCalled();
});

it("draws the fence from the engine's numbers, and shows 'not checked' only among other checks", async () => {
  renderWithProviders(<ReviewQueuePage />);
  const dialog = await openReview("Ada Obi");

  expect(within(dialog).getByText("Geo-fence · 100 m radius")).toBeInTheDocument();
  expect(within(dialog).getByText("Recorded 112 m from centre")).toBeInTheDocument();
  // The concern is the fence; integrity isn't listed as one.
  expect(within(dialog).queryByText("App integrity")).not.toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: /Other checks/ }));
  expect(within(dialog).getByText("App integrity")).toBeInTheDocument();
});

it("says so when the queue is empty", async () => {
  mockGet.mockResolvedValue(queue([]));
  renderWithProviders(<ReviewQueuePage />);

  expect(await screen.findByText(/Nothing to review/)).toBeInTheDocument();
});
