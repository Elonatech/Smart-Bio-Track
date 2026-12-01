/**
 * @jest-environment jsdom
 */
import { TrustSettingsCard } from "./TrustSettingsCard";
import { appClient } from "@/lib/api-client";
import { renderWithProviders, signInAs, screen, waitFor } from "@/test/render";
import userEvent from "@testing-library/user-event";

/**
 * The Owner's clock-in checks on /trust/settings (Phase 4 M4). Worth
 * pinning: only what changed is sent (so the audit entry names exactly that),
 * the form keeps to the server's limits, and the server's refusal — "add an
 * office network before requiring both" — reaches the Owner in its own words.
 */

jest.mock("@/lib/api-client", () => ({
  appClient: { get: jest.fn(), patch: jest.fn() },
  extractErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : "Something went wrong",
}));

const success = jest.fn();
jest.mock("@/app/components/Toast", () => ({
  useToast: () => ({ success, error: jest.fn(), info: jest.fn() }),
}));

const mockGet = appClient.get as jest.Mock;
const mockPatch = appClient.patch as jest.Mock;

const DEFAULTS = {
  locationPolicy: "EITHER",
  maxAccuracyMeters: 50,
  fenceMarginMeters: 25,
  maxSpeedKmh: 300,
  networkCount: 0,
};

beforeEach(() => {
  jest.clearAllMocks();
  signInAs("SUPER_ADMIN");
  mockGet.mockResolvedValue({ data: DEFAULTS });
  mockPatch.mockImplementation((_url: string, body: object) =>
    Promise.resolve({ data: { ...DEFAULTS, ...body } })
  );
});

it("loads the current checks, and says when no office network exists", async () => {
  renderWithProviders(<TrustSettingsCard />);

  expect(await screen.findByLabelText("GPS accuracy limit (m)")).toHaveValue(50);
  expect(mockGet).toHaveBeenCalledWith("/trust/settings");
  expect(screen.getByLabelText(/geo-fence or on an office network/i)).toBeChecked();
  expect(screen.getByText(/no office network is set up yet/)).toBeInTheDocument();
  // Nothing changed yet, so nothing to save.
  expect(screen.getByRole("button", { name: "Save clock-in checks" })).toBeDisabled();
});

it("sends only what changed", async () => {
  renderWithProviders(<TrustSettingsCard />);
  const accuracy = await screen.findByLabelText("GPS accuracy limit (m)");

  await userEvent.clear(accuracy);
  await userEvent.type(accuracy, "80");
  await userEvent.click(screen.getByRole("button", { name: "Save clock-in checks" }));

  await waitFor(() =>
    expect(mockPatch).toHaveBeenCalledWith("/trust/settings", { maxAccuracyMeters: 80 })
  );
  expect(success).toHaveBeenCalled();
});

it("keeps to the server's limits before sending anything", async () => {
  renderWithProviders(<TrustSettingsCard />);
  const speed = await screen.findByLabelText("Travel speed limit (km/h)");

  await userEvent.clear(speed);
  await userEvent.type(speed, "5");
  await userEvent.click(screen.getByRole("button", { name: "Save clock-in checks" }));

  expect(await screen.findByText("Travel speed must be at least 10")).toBeInTheDocument();
  expect(mockPatch).not.toHaveBeenCalled();
});

it("shows the server's refusal of BOTH without an office network, in its words", async () => {
  mockPatch.mockRejectedValueOnce(
    new Error(
      "Add at least one office network before requiring both location and network — otherwise every phone clock-in would be refused."
    )
  );
  renderWithProviders(<TrustSettingsCard />);

  await userEvent.click(await screen.findByLabelText(/geo-fence and on an office network/i));
  await userEvent.click(screen.getByRole("button", { name: "Save clock-in checks" }));

  expect(mockPatch).toHaveBeenCalledWith("/trust/settings", { locationPolicy: "BOTH" });
  expect(await screen.findByRole("alert")).toHaveTextContent(/Add at least one office network/);
  expect(success).not.toHaveBeenCalled();
});
