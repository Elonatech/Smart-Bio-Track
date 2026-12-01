import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { appClient } from "@/lib/api-client";

// What the Trust Score Engine judges clock-ins against (apps/api/src/trust,
// Phase 4 M4): the organisation's location policy and thresholds, and each
// branch's approved office networks. Shapes mirror trust-admin.service.ts.

/** EITHER: inside a branch's fence OR on an office network. BOTH: both. */
export type LocationPolicy = "EITHER" | "BOTH";

export interface TrustSettings {
  locationPolicy: LocationPolicy;
  maxAccuracyMeters: number;
  fenceMarginMeters: number;
  maxSpeedKmh: number;
  /** Across all branches — BOTH can't be chosen while this is 0. */
  networkCount: number;
}

export type TrustSettingsInput = Partial<Omit<TrustSettings, "networkCount">>;

/** The server's own limits (UpdateTrustSettingsDto), so the form agrees. */
export const TRUST_LIMITS = {
  maxAccuracyMeters: { min: 5, max: 1000 },
  fenceMarginMeters: { min: 0, max: 500 },
  maxSpeedKmh: { min: 10, max: 2000 },
} as const;

export async function fetchTrustSettings(): Promise<TrustSettings> {
  const { data } = await appClient.get<TrustSettings>("/trust/settings");
  return data;
}

/** Owner only. Returns the settings as saved. */
export async function updateTrustSettings(
  input: TrustSettingsInput
): Promise<TrustSettings> {
  const { data } = await appClient.patch<TrustSettings>("/trust/settings", input);
  return data;
}

export interface OfficeNetwork {
  id: string;
  /** As the server standardised it: "105.127.12.0/24", or "105.127.12.242". */
  cidr: string;
  label: string | null;
  createdAt: string;
}

const networksKey = (officeId: string) => ["offices", officeId, "networks"] as const;

/** GET /offices/:id/networks, cached per branch. */
export function useOfficeNetworks(officeId: string) {
  return useQuery({
    queryKey: networksKey(officeId),
    queryFn: () =>
      appClient
        .get<OfficeNetwork[]>(`/offices/${officeId}/networks`)
        .then((res) => res.data),
  });
}

export function useRefreshOfficeNetworks(officeId: string): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: networksKey(officeId) }),
    [queryClient, officeId]
  );
}

export async function addOfficeNetwork(
  officeId: string,
  input: { cidr: string; label?: string }
): Promise<OfficeNetwork> {
  const { data } = await appClient.post<OfficeNetwork>(
    `/offices/${officeId}/networks`,
    input
  );
  return data;
}

export async function removeOfficeNetwork(
  officeId: string,
  networkId: string
): Promise<void> {
  await appClient.delete(`/offices/${officeId}/networks/${networkId}`);
}
