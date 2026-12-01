"use client";

import { useState } from "react";
import { useAuthStore } from "@/lib/store/auth-store";
import { usePageHeader } from "@/app/components/dashboard/PageHeaderContext";
import { Toggle } from "@/app/components/dashboard/Toggle";
import { useToast } from "@/app/components/Toast";
import { SampleDataBanner } from "@/app/components/dashboard/SampleDataBanner";
import { OrganizationProfileCard } from "@/app/components/dashboard/OrganizationProfileCard";
import { TrustSettingsCard } from "@/app/components/dashboard/TrustSettingsCard";
import { Lock } from "lucide-react";
import { CURRENT_PLAN, PLAN_LABEL, isPlanUnlocked } from "@/lib/planTiers";
 

const SECURITY_POLICIES = [
  { key: "reauth12h", label: "Require re-authentication every 12 hours", defaultOn: true },
  { key: "blockUnregistered", label: "Block sign-in from unregistered devices", defaultOn: true },
  { key: "notifyHrFlags", label: "Notify HR on three consecutive flagged punches", defaultOn: false },
  { key: "enforce2fa", label: "Enforce two-factor authentication for admin s", defaultOn: true },
] as const;

type PolicyKey = (typeof SECURITY_POLICIES)[number]["key"];

export default function SuperAdminSettingsPage() {
  const toast = useToast();
  const orgName = useAuthStore((state) => state.user?.organizationName) ?? "Your organization";
  usePageHeader("Organization settings", "Changes are written to the immutable audit log");

  const [policies, setPolicies] = useState<Record<PolicyKey, boolean>>(
    Object.fromEntries(SECURITY_POLICIES.map((p) => [p.key, p.defaultOn])) as Record<PolicyKey, boolean>
  );

  const isSecurityUnlocked = isPlanUnlocked("ENTERPRISE", CURRENT_PLAN);
  const [auditRetentionYears, setAuditRetentionYears] = useState(7);
  const [punchRetentionYears, setPunchRetentionYears] = useState(5);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Partial: the organization profile and clock-in checks are real
          (PATCH /organization, PATCH /trust/settings); the security policy
          and data retention cards after them are still sample. */}
      <SampleDataBanner partial />
      <OrganizationProfileCard />
      <TrustSettingsCard />

      {/* Security policy — Enterprise ("Single Sign-On & custom password
          policy" on the pricing page). The page itself is open on every
          plan; this card is locked inside it. The fieldset disables every
          control within, the Save button included. */}
      <div className="bg-surface border border-neutral/20 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-heading">Security policy</h2>
          {!isSecurityUnlocked && (
            <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
              <Lock className="h-3 w-3" strokeWidth={2} />
              {PLAN_LABEL.ENTERPRISE} plan
            </span>
          )}
        </div>
        {!isSecurityUnlocked && (
          <p className="-mt-2 mb-4 text-sm text-neutral">
            Available on the {PLAN_LABEL.ENTERPRISE} plan.
          </p>
        )}
        <fieldset disabled={!isSecurityUnlocked} className="disabled:opacity-50">

        <div className="space-y-4">
          {SECURITY_POLICIES.map((policy) => (
            <div key={policy.key} className="flex items-center justify-between">
              <span className="text-sm text-heading">{policy.label}</span>
              <Toggle
                checked={policies[policy.key]}
                onChange={(checked) =>
                  setPolicies((prev) => ({ ...prev, [policy.key]: checked }))
                }
                label={policy.label}
              />
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={() =>
            toast.info(
              "Security policy applied on this screen",
              "Not saved to the server yet — organization settings have no backend model."
            )
          }
          className="mt-4 rounded-md bg-primary text-white px-4 py-2 text-sm font-medium hover:bg-primary/90"
        >
          Save policy
        </button>
        </fieldset>
      </div>

      {/* Data retention */}
      <div className="bg-surface border border-neutral/20 rounded-xl p-5">
        <h2 className="text-base font-semibold text-heading mb-4">Data retention</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="auditRetention" className="block text-sm font-medium text-heading mb-1">
              Audit log retention (years)
            </label>
            <input
              id="auditRetention"
              type="number"
              min={1}
              max={20}
              value={auditRetentionYears}
              onChange={(e) => setAuditRetentionYears(Number(e.target.value))}
              className="w-full rounded-md border border-neutral/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
          <div>
            <label htmlFor="punchRetention" className="block text-sm font-medium text-heading mb-1">
              Punch record retention (years)
            </label>
            <input
              id="punchRetention"
              type="number"
              min={1}
              max={20}
              value={punchRetentionYears}
              onChange={(e) => setPunchRetentionYears(Number(e.target.value))}
              className="w-full rounded-md border border-neutral/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>
        </div>

        <p className="text-xs text-neutral mt-4">
          These settings apply to {orgName} only. Raw biometric data is never
          transmitted or stored.
        </p>

        <button
          type="button"
          onClick={() =>
            toast.info(
              "Retention periods applied on this screen",
              "Not saved to the server yet — organization settings have no backend model."
            )
          }
          className="mt-4 rounded-md bg-primary text-white px-4 py-2 text-sm font-medium hover:bg-primary/90"
        >
          Save retention
        </button>
      </div>
    </div>
  );
}
