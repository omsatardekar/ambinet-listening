import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { api, ApiError } from "../api";
import { Modal, useToast } from "../components";
import { fmtDateTime } from "../lib";
import type { Appt } from "../types";
import { ScheduleForm } from "./forms";
import { ConsentPanel } from "./shared";

type Post = (a: Appt, action: "check_in" | "undo_check_in" | "cancel" | "no_show", reason?: string) => Promise<void>;

/**
 * Everything the front desk can do to an appointment, with its dialogs.
 * Check-in is refused by the server while recording consent is missing, so the consent form opens right there and the patient is checked in once it is signed.
 */
export function useAppointmentActions(reload: () => void) {
  const [toast, toastNode] = useToast();
  const [consentFor, setConsentFor] = useState<Appt | null>(null);
  const [cancelFor, setCancelFor] = useState<Appt | null>(null);
  const [moveFor, setMoveFor] = useState<Appt | null>(null);

  const post: Post = async (a, action, reason) => { await api(`/api/appointments/${a.id}/status`, { body: { action, reason } }); };
  const run = async (fn: () => Promise<void>, done: string) => {
    try { await fn(); toast(done); reload(); }
    catch (e) { toast(e instanceof Error ? e.message : "That did not work."); reload(); }
  };

  const checkIn = async (a: Appt) => {
    try { await post(a, "check_in"); toast(`${a.patient.name} is checked in`); reload(); }
    catch (e) {
      if (e instanceof ApiError && e.code === "consent_required") setConsentFor(a);
      else { toast(e instanceof Error ? e.message : "Could not check in."); reload(); }
    }
  };
  const undo = (a: Appt) => run(() => post(a, "undo_check_in"), "Check-in undone");
  const noShow = (a: Appt) => run(() => post(a, "no_show"), `${a.patient.name} marked as a no-show`);

  const modals: ReactNode = (
    <>
      {toastNode}
      {consentFor && (
        <Modal wide title="Recording consent is needed" subtitle={`${consentFor.patient.name} cannot be checked in until the consent is signed.`} onClose={() => setConsentFor(null)}>
          <ConsentPanel patient={{ id: consentFor.patient.id, name: consentFor.patient.name }} submitLabel="Save consent and check in" onCancel={() => setConsentFor(null)}
            onSaved={() => { const a = consentFor; setConsentFor(null); void run(() => post(a, "check_in"), `${a.patient.name} is checked in`); }} />
        </Modal>
      )}
      {cancelFor && <CancelModal appt={cancelFor} onClose={() => setCancelFor(null)} onConfirm={async (reason) => { const a = cancelFor; setCancelFor(null); await run(() => post(a, "cancel", reason), "Appointment cancelled"); }} />}
      {moveFor && (
        <Modal wide title="Change appointment" subtitle={`${moveFor.patient.name} · currently ${fmtDateTime(moveFor.scheduled_at)}`} onClose={() => setMoveFor(null)}>
          <ScheduleForm existing={moveFor} onCancel={() => setMoveFor(null)} submitLabel="Save changes" onSaved={() => { setMoveFor(null); toast("Appointment updated"); reload(); }} />
        </Modal>
      )}
    </>
  );
  return { checkIn, undo, noShow, askCancel: setCancelFor, askMove: setMoveFor, modals };
}

function CancelModal({ appt, onClose, onConfirm }: { appt: Appt; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Cancel this appointment?" subtitle={`${appt.patient.name} · ${fmtDateTime(appt.scheduled_at)} with ${appt.doctor.name}`} onClose={onClose}>
      <label className="block"><span className="mb-1.5 block text-[12.5px] font-semibold text-ink-soft">Reason (optional)</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="For example “Patient called to rebook”"
          className="h-11 w-full rounded-xl bg-white px-3.5 text-[14px] ring-1 ring-inset ring-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500" /></label>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-10 rounded-xl px-4 text-[13.5px] font-semibold text-ink-soft hover:bg-slate-100">Keep appointment</button>
        <button type="button" disabled={busy} onClick={() => { setBusy(true); void onConfirm(reason); }} className="inline-flex h-10 items-center gap-2 rounded-xl bg-rose-600 px-5 text-[13.5px] font-semibold text-white hover:bg-rose-500 disabled:opacity-60">
          {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Cancel appointment</button>
      </div>
    </Modal>
  );
}
