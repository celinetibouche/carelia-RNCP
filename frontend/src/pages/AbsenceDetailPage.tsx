import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router'
import { CalendarDays, Pencil } from 'lucide-react'
import { api, json, type Absence } from '../api.ts'
import {
  absenceLength, canCancel, canChangeEndDate, canRecordDocument, formatPeriod,
  reasonLabels, reasonTones, todayInParis
} from '../absences.ts'
import { useAuth } from '../useAuth.ts'
import { isStaff } from '../permissions.ts'
import { PageHeader } from '../components/layout/PageHeader.tsx'
import { Button } from '../components/ui/Button.tsx'
import { ConfirmDialog } from '../components/ui/ConfirmDialog.tsx'
import { FormField, TextInput } from '../components/ui/FormField.tsx'
import { InlineError, LoadingText } from '../components/ui/InlineStatus.tsx'
import { Tag } from '../components/ui/Tag.tsx'

// P11 (parent, US3 et US4) et S12 (équipe, + US7) : détail d'une absence.
// Chaque action n'est proposée que si la règle la permet (copies des règles dans absences.ts) ;
// le serveur refait toujours le contrôle et son message s'affiche en cas de refus.
export function AbsenceDetailPage() {
  const { user } = useAuth()
  const staff = isStaff(user.role)
  const navigate = useNavigate()
  const { absenceId } = useParams()
  const [absence, setAbsence] = useState<Absence | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editingEnd, setEditingEnd] = useState(false)
  const [newEndDate, setNewEndDate] = useState('')
  const [confirmCancel, setConfirmCancel] = useState(false)

  useEffect(() => {
    let cancelled = false
    api<Absence>(`/absences/${absenceId}`)
      .then((loaded) => { if (!cancelled) setAbsence(loaded) })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Chargement impossible.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [absenceId])

  // Exécute une action sur l'absence : bouton bloqué pendant l'appel, erreur du serveur affichée.
  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Action impossible.')
    } finally { setBusy(false) }
  }

  // RG11 : l'équipe coche ou décoche « Justificatif reçu ».
  const toggleDocument = (received: boolean) => run(async () => {
    setAbsence(await api<Absence>(`/absences/${absenceId}`, json('PATCH', { documentReceived: received })))
  })

  // RG10 : nouvelle date de fin (RG4 et RG8 vérifiés par le serveur).
  const saveEndDate = (event: FormEvent) => { event.preventDefault(); void run(async () => {
    setAbsence(await api<Absence>(`/absences/${absenceId}`, json('PATCH', { endDate: newEndDate })))
    setEditingEnd(false)
  }) }

  // RG9 : l'annulation supprime l'absence, puis on revient à la liste de l'enfant.
  const cancelAbsence = () => run(async () => {
    await api(`/absences/${absenceId}`, { method: 'DELETE' })
    navigate(`/enfants/${absence!.childId}/absences`, { replace: true })
  })

  const today = todayInParis()
  const days = absence ? absenceLength(absence.startDate, absence.endDate) : 0

  return <>
    <PageHeader title="Détail de l'absence" showBack showNotifications={false} />
    {loading && <LoadingText />}
    {!absence && error && <InlineError message={error} />}
    {absence && <div className="grid gap-4">
      {/* En-tête : icône, motif, période et durée. */}
      <section className="flex flex-col items-center gap-3 rounded-card border border-border bg-card px-5 py-6 text-center">
        <span className="grid size-12 place-items-center rounded-xl bg-accent text-ring"><CalendarDays size={22} aria-hidden="true" /></span>
        <Tag tone={reasonTones[absence.reason]}>{reasonLabels[absence.reason]}</Tag>
        {/* h2 : prend la police à empattement des titres, comme la maquette. */}
        <h2 className="text-[26px] font-semibold leading-tight">{formatPeriod(absence.startDate, absence.endDate)}</h2>
        <p className="text-sm text-muted-foreground">{days} {days > 1 ? 'jours' : 'jour'} d'absence</p>
      </section>

      <section className="rounded-card border border-border bg-card px-5">
        <Row label="Enfant">{absence.childFirstName} {absence.childLastName}</Row>
        {absence.comment && <Row label="Commentaire">{absence.comment}</Row>}
        <Row label="Déclarée par">{absence.declaredByName ?? 'Compte supprimé'}</Row>
        {/* Une absence injustifiée n'attend pas de justificatif (RG11). */}
        {absence.requiresDocument && <Row label="Document">{absence.documentReceivedAt ? 'Justificatif reçu' : 'Justificatif attendu'}</Row>}
      </section>

      {/* Interrupteur réservé à l'équipe, pendant l'absence ou dans les 7 jours suivants (RG11). */}
      {staff && canRecordDocument(absence, today) && <section className="flex items-center justify-between gap-4 rounded-card border border-border bg-card p-5">
        <div>
          <p id="document-label" className="font-semibold">Justificatif reçu</p>
          <p className="text-sm text-muted-foreground">Confirmer la réception du document</p>
        </div>
        <Switch labelledBy="document-label" checked={Boolean(absence.documentReceivedAt)} disabled={busy} onChange={(checked) => void toggleDocument(checked)} />
      </section>}

      {error && <InlineError message={error} />}

      {canChangeEndDate(absence.endDate, today) && (editingEnd
        ? <form onSubmit={saveEndDate} className="grid gap-3 rounded-card border border-border bg-card p-5">
          {/* La nouvelle fin ne peut pas être avant le début ni dans le passé. */}
          <FormField label="Nouvelle date de fin" htmlFor="absence-new-end" required>
            <TextInput type="date" min={absence.startDate > today ? absence.startDate : today} value={newEndDate} onChange={(event) => setNewEndDate(event.target.value)} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" onClick={() => setEditingEnd(false)}>Annuler</Button>
            <Button type="submit" loading={busy}>Enregistrer</Button>
          </div>
        </form>
        : <Button variant="outline" size="lg" className="w-full" icon={<Pencil size={18} />} onClick={() => { setNewEndDate(absence.endDate); setEditingEnd(true) }}>Modifier la date de fin</Button>)}

      {canCancel(absence.startDate, today) && <button type="button" onClick={() => setConfirmCancel(true)}
        className="min-h-12 w-full rounded-lg border border-[#dcb1a6] bg-[#f0dcd5] text-base font-semibold text-[#8d453b]">
        Annuler l'absence
      </button>}
    </div>}

    <ConfirmDialog open={confirmCancel} title="Annuler cette absence ?" description="Elle sera supprimée et l'équipe ne la verra plus."
      confirmLabel="Annuler l'absence" cancelLabel="Garder" busy={busy}
      onConfirm={() => { setConfirmCancel(false); void cancelAbsence() }} onCancel={() => setConfirmCancel(false)} />
  </>
}

// Ligne « libellé à gauche, valeur à droite » de la carte d'informations.
function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex items-baseline justify-between gap-4 border-b border-border py-4 last:border-b-0">
    <span className="text-muted-foreground">{label}</span>
    <span className="text-right font-semibold">{children}</span>
  </div>
}

// Interrupteur accessible : un bouton avec role="switch" et aria-checked (annoncé « activé / désactivé »).
function Switch({ checked, disabled, onChange, labelledBy }: { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; labelledBy: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-labelledby={labelledBy} disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:opacity-60 ${checked ? 'bg-primary' : 'bg-border'}`}>
    <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-[left] ${checked ? 'left-7' : 'left-1'}`} />
  </button>
}
