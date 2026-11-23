import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { api, json, type Absence, type AbsenceReason, type Child } from '../api.ts'
import { addDays, reasonLabels, reasonOrder, todayInParis } from '../absences.ts'
import { useAuth } from '../useAuth.ts'
import { isParent } from '../permissions.ts'
import { PageHeader } from '../components/layout/PageHeader.tsx'
import { Button } from '../components/ui/Button.tsx'
import { FormField, SelectField, TextArea, TextInput } from '../components/ui/FormField.tsx'
import { InlineError, LoadingText } from '../components/ui/InlineStatus.tsx'

// P10 (parent, US1) et S11 (équipe, US6) : un seul formulaire.
// - Le choix de l'enfant n'apparaît que s'il y a un choix à faire (équipe, ou parent de plusieurs enfants).
// - Le formulaire guide l'utilisateur (dates minimales, commentaire obligatoire), mais c'est le serveur
//   qui applique les règles : ses messages d'erreur (chevauchement, délai…) sont affichés tels quels.
export function DeclareAbsencePage() {
  const { user } = useAuth()
  const parent = isParent(user.role)
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const today = todayInParis()

  const [children, setChildren] = useState<Child[]>([])
  const [childId, setChildId] = useState(searchParams.get('childId') ?? '')
  const [startDate, setStartDate] = useState(today)
  const [endDate, setEndDate] = useState(today)
  const [reason, setReason] = useState<AbsenceReason>('ILLNESS')
  const [comment, setComment] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Enfants accessibles : le serveur renvoie ceux du parent, ou ceux de la crèche pour l'équipe.
  // Sans enfant indiqué dans l'adresse, le premier est présélectionné.
  useEffect(() => {
    let cancelled = false
    api<Child[]>('/children')
      .then((loaded) => {
        if (cancelled) return
        const active = loaded.filter((child) => child.isActive)
        setChildren(active)
        setChildId((current) => current || String(active[0]?.childId ?? ''))
      })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Chargement impossible.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const unjustified = reason === 'UNJUSTIFIED'
  // RG3 : pas de date passée. RG6 : un parent déclare une absence injustifiée au plus tard l'avant-veille.
  const minStart = unjustified && parent ? addDays(today, 2) : today

  // Changer de motif ou de début peut rendre les dates incohérentes : on les remonte au minimum
  // plutôt que de laisser l'utilisateur découvrir l'erreur à l'envoi.
  function changeReason(next: AbsenceReason) {
    setReason(next)
    const min = next === 'UNJUSTIFIED' && parent ? addDays(today, 2) : today
    if (startDate < min) { setStartDate(min); if (endDate < min) setEndDate(min) }
  }
  function changeStart(value: string) {
    setStartDate(value)
    if (endDate < value) setEndDate(value) // RG4 : la fin suit le début
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError('')
    try {
      const created = await api<Absence>('/absences', json('POST', {
        childId: Number(childId), reason, startDate, endDate, comment: comment.trim() || null,
      }))
      // Retour à la liste de l'enfant, où la nouvelle absence apparaît. « replace » : le bouton
      // retour du navigateur ne ramène pas sur un formulaire déjà envoyé.
      navigate(`/enfants/${created.childId}/absences`, { replace: true })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Déclaration impossible.')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <PageHeader title="Déclarer une absence" showBack showNotifications={false} />
    {loading && <LoadingText />}
    {!loading && children.length === 0 && !error && <p className="text-sm text-muted-foreground">Aucun enfant accessible.</p>}
    {!loading && children.length > 0 && <form onSubmit={submit} className="grid gap-5">
      {(!parent || children.length > 1) && <FormField label="Enfant" htmlFor="absence-child" required>
        <SelectField value={childId} onChange={(event) => setChildId(event.target.value)}>
          {children.map((child) => <option key={child.childId} value={child.childId}>{child.firstName} {child.lastName}</option>)}
        </SelectField>
      </FormField>}

      <div className="grid grid-cols-2 gap-3">
        <FormField label="Date de début" htmlFor="absence-start" required>
          <TextInput type="date" min={minStart} value={startDate} onChange={(event) => changeStart(event.target.value)} />
        </FormField>
        <FormField label="Date de fin" htmlFor="absence-end" required>
          <TextInput type="date" min={startDate} value={endDate} onChange={(event) => setEndDate(event.target.value)} />
        </FormField>
      </div>

      {/* Motif : boutons à bascule de la maquette. aria-pressed annonce le choix aux lecteurs d'écran. */}
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 text-sm font-medium">Motif</legend>
        <div className="flex flex-wrap gap-2">
          {reasonOrder.map((item) => <button key={item} type="button" aria-pressed={reason === item}
            onClick={() => changeReason(item)}
            className={`min-h-11 rounded-lg border px-4 text-sm ${reason === item ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground'}`}>
            {reasonLabels[item]}
          </button>)}
        </div>
        {unjustified && parent && <p className="text-sm text-muted-foreground">Une absence injustifiée se déclare au moins 48 h à l'avance.</p>}
      </fieldset>

      {/* RG7 : commentaire obligatoire pour une absence injustifiée, facultatif sinon. */}
      <FormField label={unjustified ? 'Commentaire' : 'Commentaire (facultatif)'} htmlFor="absence-comment" required={unjustified}>
        <TextArea maxLength={500} placeholder={unjustified ? 'Expliquez la raison de l\'absence…' : 'Ajoutez une précision…'}
          value={comment} onChange={(event) => setComment(event.target.value)} />
      </FormField>

      {error && <InlineError message={error} />}
      <Button type="submit" loading={busy} className="min-h-14 w-full text-base">Valider l'absence</Button>
    </form>}
    {!loading && error && children.length === 0 && <InlineError message={error} />}
  </>
}
