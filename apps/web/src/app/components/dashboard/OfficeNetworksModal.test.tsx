/**
 * @jest-environment jsdom
 */
import { OfficeNetworksModal } from "./OfficeNetworksModal";
import { appClient } from "@/lib/api-client";
import { renderWithProviders, signInAs, screen, waitFor } from "@/test/render";
import userEvent from "@testing-library/user-event";

/**
 * One branch's office networks on /offices/:id/networks (Phase 4 M4). The
 * server standardises and vets every range; this pins that the modal sends
 * what was typed, shows the server's answer (the standardised range, or the
 * refusal in its own words), and re-reads the list after each change.
 */

jest.mock("@/lib/api-client", () => ({
  appClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn() },
  extractErrorMessage: (err: unknown) =>
    err instanceof Error ? err.message : "Something went wrong",
}));

const success = jest.fn();
jest.mock("@/app/components/Toast", () => ({
  useToast: () => ({ success, error: jest.fn(), info: jest.fn() }),
}));

const mockGet = appClient.get as jest.Mock;
const mockPost = appClient.post as jest.Mock;
const mockDelete = appClient.delete as jest.Mock;

const OFFICE = { id: "o1", name: "Ibadan HQ" };
const FIBRE = {
  id: "n1",
  cidr: "105.127.12.0/24",
  label: "Main fibre",
  createdAt: "2026-12-01T09:00:00Z",
};

beforeEach(() => {
  jest.clearAllMocks();
  signInAs("SUPER_ADMIN");
  mockGet.mockResolvedValue({ data: [FIBRE] });
  mockPost.mockResolvedValue({
    data: { id: "n2", cidr: "41.58.10.7", label: null, createdAt: "2026-12-01T10:00:00Z" },
  });
  mockDelete.mockResolvedValue({ data: {} });
});

it("lists the branch's networks", async () => {
  renderWithProviders(<OfficeNetworksModal office={OFFICE} onClose={jest.fn()} />);

  expect(await screen.findByText("105.127.12.0/24")).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledWith("/offices/o1/networks");
  expect(screen.getByText("Main fibre")).toBeInTheDocument();
});

it("adds what was typed, announces the server's standard form, and re-reads the list", async () => {
  renderWithProviders(<OfficeNetworksModal office={OFFICE} onClose={jest.fn()} />);
  await screen.findByText("105.127.12.0/24");

  await userEvent.type(screen.getByLabelText("Address or range"), " 41.58.10.7 ");
  await userEvent.click(screen.getByRole("button", { name: "Add network" }));

  expect(mockPost).toHaveBeenCalledWith("/offices/o1/networks", { cidr: "41.58.10.7" });
  await waitFor(() =>
    expect(success).toHaveBeenCalledWith("Office network added", "41.58.10.7 for Ibadan HQ.")
  );
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Address or range")).toHaveValue("");
});

it("shows the server's refusal of a private range in its own words", async () => {
  mockPost.mockRejectedValueOnce(
    new Error(
      "192.168.1.0/24 is a private or local address. Use your office's public address — the one whatismyip.com shows from the office."
    )
  );
  renderWithProviders(<OfficeNetworksModal office={OFFICE} onClose={jest.fn()} />);
  await screen.findByText("105.127.12.0/24");

  await userEvent.type(screen.getByLabelText("Address or range"), "192.168.1.0/24");
  await userEvent.click(screen.getByRole("button", { name: "Add network" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/private or local address/);
  expect(success).not.toHaveBeenCalled();
  // What was typed stays, so it can be corrected rather than retyped.
  expect(screen.getByLabelText("Address or range")).toHaveValue("192.168.1.0/24");
});

it("removes a network, and shows the refusal when it's the last one under BOTH", async () => {
  mockDelete.mockRejectedValueOnce(
    new Error(
      'This is the last office network while both location and network are required. Switch the policy to "either" first, or add another network.'
    )
  );
  renderWithProviders(<OfficeNetworksModal office={OFFICE} onClose={jest.fn()} />);

  await userEvent.click(await screen.findByRole("button", { name: "Remove 105.127.12.0/24" }));

  expect(mockDelete).toHaveBeenCalledWith("/offices/o1/networks/n1");
  expect(await screen.findByRole("alert")).toHaveTextContent(/last office network/);
});

it("says what an empty list means", async () => {
  mockGet.mockResolvedValue({ data: [] });
  renderWithProviders(<OfficeNetworksModal office={OFFICE} onClose={jest.fn()} />);

  expect(await screen.findByText(/judged by its geo-fence alone/)).toBeInTheDocument();
});
