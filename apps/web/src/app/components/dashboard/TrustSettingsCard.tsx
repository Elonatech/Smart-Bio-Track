"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useToast } from "@/app/components/Toast";
import { extractErrorMessage } from "@/lib/api-client";
import {
  TRUST_LIMITS,
  fetchTrustSettings,
  updateTrustSettings,
  type TrustSettings,
} from "@/lib/trustSettings";

// The rules every phone clock-in is judged by (GET/PATCH /trust/settings,
// Phase 4 M4). Replaces two sample cards — "auto-approve above a score" and
// per-signal toggles — that described a design the engine doesn't have:
// fixed rules decide (D8), and the checks themselves can't be switched off.

// The inputs register with valueAsNumber, so an empty box arrives as NaN —
// which z.number() refuses with the message below.
const between = (name: string, { min, max }: { min: number; max: number }) =>
  z
    .number({ message: `${name} must be a number` })
    .int(`${name} must be a whole number`)
    .min(min, `${name} must be at least ${min}`)
    .max(max, `${name} must be at most ${max}`);

const schema = z.object({
  locationPolicy: z.enum(["EITHER", "BOTH"]),
  maxAccuracyMeters: between("GPS accuracy", TRUST_LIMITS.maxAccuracyMeters),
  fenceMarginMeters: between("Fence margin", TRUST_LIMITS.fenceMarginMeters),
  maxSpeedKmh: between("Travel speed", TRUST_LIMITS.maxSpeedKmh),
});
type Values = z.infer<typeof schema>;

const inputClass =
  "w-full rounded-md border border-neutral/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary";

export function TrustSettingsCard() {
  const toast = useToast();
  const [settings, setSettings] = useState<TrustSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, isDirty, dirtyFields },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  useEffect(() => {
    let isActive = true;
    fetchTrustSettings()
      .then((data) => {
        if (!isActive) return;
        setSettings(data);
        setLoadError(null);
        reset(data);
      })
      .catch((error) => {
        if (isActive) setLoadError(extractErrorMessage(error));
      });
    return () => {
      isActive = false;
    };
  }, [reset, reloadKey]);

  const onSubmit = async (values: Values) => {
    setSaveError(null);
    try {
      // Only what changed, so the audit entry names exactly that.
      const saved = await updateTrustSettings(
        Object.fromEntries(
          Object.entries(values).filter(
            ([key]) => dirtyFields[key as keyof Values]
          )
        )
      );
      setSettings(saved);
      reset(saved);
      toast.success("Clock-in checks updated", "Changes are recorded in the audit log.");
    } catch (error) {
      // e.g. "Add at least one office network before requiring both…"
      setSaveError(extractErrorMessage(error));
    }
  };

  return (
    <div className="lg:col-span-2 bg-surface border border-neutral/20 rounded-xl p-5">
      <h2 className="text-base font-semibold text-heading">Clock-in checks</h2>
      <p className="text-sm text-neutral mt-1 mb-4">
        Every phone clock-in must come from the employee&apos;s registered phone.
        These settings decide where it may come from. Website clock-ins are
        always sent to HR for review.
      </p>

      {loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-alert/30 bg-alert/10 px-4 py-3">
          <p className="min-w-0 text-sm text-alert wrap-break-word">
            Couldn&apos;t load the clock-in checks: {loadError}
          </p>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="inline-flex items-center gap-2 text-sm font-medium text-heading hover:underline"
          >
            <RefreshCw className="h-4 w-4" strokeWidth={2} />
            Try again
          </button>
        </div>
      ) : !settings ? (
        <p className="text-sm text-neutral">Loading…</p>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          {saveError && (
            <div
              role="alert"
              className="mb-4 rounded-md bg-alert/10 border border-alert/30 text-alert text-sm px-3 py-2 wrap-break-word"
            >
              {saveError}
            </div>
          )}

          <fieldset className="mb-5">
            <legend className="text-sm font-medium text-heading mb-2">
              Where can staff clock in from?
            </legend>
            <label className="flex items-start gap-2.5 mb-2 text-sm text-heading">
              <input
                type="radio"
                value="EITHER"
                {...register("locationPolicy")}
                className="mt-0.5"
              />
              <span>
                Inside a branch&apos;s geo-fence <strong>or</strong> on an office
                network
                <span className="block text-[12px] text-neutral">
                  Recommended. Either one is enough.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-sm text-heading">
              <input
                type="radio"
                value="BOTH"
                {...register("locationPolicy")}
                className="mt-0.5"
              />
              <span>
                Inside a geo-fence <strong>and</strong> on an office network
                <span className="block text-[12px] text-neutral">
                  Strictest. Needs a fixed office internet address —{" "}
                  {settings.networkCount === 0
                    ? "no office network is set up yet; add one on the Branches page first."
                    : `${settings.networkCount} office network${settings.networkCount === 1 ? " is" : "s are"} set up.`}
                </span>
              </span>
            </label>
          </fieldset>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <NumberField
              id="trust-accuracy"
              label="GPS accuracy limit (m)"
              hint="A rougher fix than this is sent to HR, not trusted."
              error={errors.maxAccuracyMeters?.message}
              {...register("maxAccuracyMeters", { valueAsNumber: true })}
            />
            <NumberField
              id="trust-margin"
              label="Fence margin (m)"
              hint="This far outside a fence is sent to HR, not refused."
              error={errors.fenceMarginMeters?.message}
              {...register("fenceMarginMeters", { valueAsNumber: true })}
            />
            <NumberField
              id="trust-speed"
              label="Travel speed limit (km/h)"
              hint="Faster than this between two clock-ins is sent to HR."
              error={errors.maxSpeedKmh?.message}
              {...register("maxSpeedKmh", { valueAsNumber: true })}
            />
          </div>

          <button
            type="submit"
            disabled={!isDirty || isSubmitting}
            className="mt-5 rounded-md bg-primary text-white px-4 py-2 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? "Saving…" : "Save clock-in checks"}
          </button>
        </form>
      )}
    </div>
  );
}

const NumberField = ({
  id,
  label,
  hint,
  error,
  ...input
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
} & React.InputHTMLAttributes<HTMLInputElement> & {
    ref?: React.Ref<HTMLInputElement>;
  }) => (
  <div>
    <label htmlFor={id} className="block text-sm font-medium text-heading mb-1">
      {label}
    </label>
    <input id={id} type="number" inputMode="numeric" className={inputClass} {...input} />
    <p className="mt-1 text-[12px] text-neutral">{hint}</p>
    {error && <p className="mt-1 text-sm text-alert">{error}</p>}
  </div>
);
