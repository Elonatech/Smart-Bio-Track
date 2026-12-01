"use client";

import { useRef, useState } from "react";
import { Trash2, X } from "lucide-react";
import { useModalA11y } from "@/lib/useModalA11y";
import { extractErrorMessage } from "@/lib/api-client";
import { useToast } from "@/app/components/Toast";
import {
  addOfficeNetwork,
  removeOfficeNetwork,
  useOfficeNetworks,
  useRefreshOfficeNetworks,
} from "@/lib/trustSettings";

// One branch's approved office networks (GET/POST/DELETE
// /offices/:id/networks, Phase 4 M4). A phone clock-in from one of these
// internet addresses counts as "on the office network".
//
// The server does the checking — standard form, too-broad ranges, private
// addresses — so this shows its refusals in its own words rather than
// guessing at them here.

interface OfficeNetworksModalProps {
  office: { id: string; name: string };
  onClose: () => void;
}

const inputClass =
  "w-full rounded-md border border-neutral/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary";

export function OfficeNetworksModal({ office, onClose }: OfficeNetworksModalProps) {
  const toast = useToast();
  const panelRef = useRef<HTMLDivElement>(null);
  const networks = useOfficeNetworks(office.id);
  const refresh = useRefreshOfficeNetworks(office.id);
  const [cidr, setCidr] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useModalA11y(panelRef, onClose);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (!cidr.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await addOfficeNetwork(office.id, {
        cidr: cidr.trim(),
        ...(label.trim() ? { label: label.trim() } : {}),
      });
      setCidr("");
      setLabel("");
      toast.success("Office network added", `${saved.cidr} for ${office.name}.`);
      await refresh();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(networkId: string, shown: string) {
    setBusy(true);
    setError(null);
    try {
      await removeOfficeNetwork(office.id, networkId);
      toast.success("Office network removed", shown);
      await refresh();
    } catch (err) {
      // e.g. the last network while both location and network are required.
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="office-networks-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-lg max-h-[90dvh] flex flex-col bg-surface rounded-xl border border-neutral/20 outline-none"
      >
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-neutral/20 shrink-0">
          <div className="min-w-0">
            <h2 id="office-networks-title" className="text-lg font-semibold text-heading truncate">
              Office networks — {office.name}
            </h2>
            <p className="text-[13px] text-neutral mt-1">
              Clock-ins from these internet addresses count as on the office network.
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

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {error && (
            <p role="alert" className="mb-4 rounded-md bg-alert/10 border border-alert/30 text-alert text-sm px-3 py-2 wrap-break-word">
              {error}
            </p>
          )}

          {networks.isPending ? (
            <p className="text-sm text-neutral">Loading…</p>
          ) : networks.isError ? (
            <p className="text-sm text-alert">{extractErrorMessage(networks.error)}</p>
          ) : networks.data.length === 0 ? (
            <p className="text-sm text-neutral">
              None yet. Staff at this branch are judged by its geo-fence alone.
            </p>
          ) : (
            <ul className="divide-y divide-neutral/10 border border-neutral/20 rounded-md">
              {networks.data.map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-heading tabular-nums">{n.cidr}</p>
                    {n.label && <p className="text-[12px] text-neutral truncate">{n.label}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => remove(n.id, n.cidr)}
                    disabled={busy}
                    aria-label={`Remove ${n.cidr}`}
                    className="text-alert hover:opacity-80 disabled:opacity-50 shrink-0"
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={add} className="mt-6" noValidate>
            <h3 className="text-sm font-medium text-heading mb-2">Add a network</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="network-cidr" className="block text-[13px] text-heading mb-1">
                  Address or range
                </label>
                <input
                  id="network-cidr"
                  value={cidr}
                  onChange={(e) => setCidr(e.target.value)}
                  placeholder="105.127.12.242"
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="network-label" className="block text-[13px] text-heading mb-1">
                  Label (optional)
                </label>
                <input
                  id="network-label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Main fibre"
                  maxLength={100}
                  className={inputClass}
                />
              </div>
            </div>
            <p className="mt-2 text-[12px] text-neutral">
              Use the office&apos;s <strong>public</strong> address: open
              whatismyip.com on a computer connected to the office internet. Not
              a 192.168… or 10… address — those are only seen inside the office.
            </p>
            <button
              type="submit"
              disabled={busy || !cidr.trim()}
              className="mt-3 rounded-md bg-primary text-white px-4 py-2 text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? "Saving…" : "Add network"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
