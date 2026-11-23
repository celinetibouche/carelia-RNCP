import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { Check, ChevronRight, Clock, Plus } from 'lucide-react'
import { api, type Absence, type Child } from '../api.ts'
import { formatPeriod, reasonLabels, reasonTones, todayInParis } from '../absences.ts'
import { PageHeader } from '../components/layout/PageHeader.tsx'
import { EmptyState } from '../components/ui/EmptyState.tsx'
import { InlineError, LoadingText } from '../components/ui/InlineStatus.tsx'
import { Tag } from '../components/ui/Tag.tsx'

// P9 (parent) et vue équipe de la fiche enfant (US2, US8) : absences d'un enfant.
// Le serveur choisit ce qui est renvoyé : en cours et à venir pour un parent, plus celles finies
// depuis moins de 7 jours pour l'équipe (RG11). Ici on se contente de les ranger en deux sections.
export function ChildAbsencesPage() {
  const { childId } = useParams()
  const id = Number(childId)
  const [child, setChild] = useState<Child | null>(null)
  const [absences, setAbsences] = useState<Absence[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    Promise.all([api<Child>(`/children/${id}`), api<Absence[]>(`/absences?childId=${id}`)])
      .then(([loadedChild, loadedAbsences]) => { if (!cancelled) { setChild(loadedChild); setAbsences(loadedAbsences) } })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Chargement impossible.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [id, attempt])

  // Dates "AAAA-MM-JJ" : la comparaison de textes suffit. Une absence finie avant aujourd'hui
  // n'est visible que par l'équipe, dans « Récentes ».
  const today = todayInParis()
  const upcoming = absences.filter((absence) => absence.endDate >= today)
  const recent = absences.filter((absence) => absence.endDate < today).reverse()

  return <>
    <PageHeader title={child ? `Absences de ${child.firstName}` : 'Absences'} showBack />
    {loading && <LoadingText />}
    {error && <InlineError message={error} onRetry={() => { setError(''); setLoading(true); setAttempt((value) => value + 1) }} />}
    {!loading && !error && <>
      <Link to={`/absences/nouvelle?childId=${id}`} className="mb-6 flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-primary text-base font-semibold text-primary-foreground">
        <Plus size={20} aria-hidden="true" />Déclarer une absence
      </Link>

      <Section title="À venir">
        {upcoming.length === 0
          ? <EmptyState title="Aucune absence prévue" description="Les absences déclarées apparaîtront ici." className="min-h-0 rounded-card border border-dashed border-border" />
          : upcoming.map((absence) => <AbsenceCard key={absence.absenceId} absence={absence} />)}
      </Section>
      {recent.length > 0 && <Section title="Récentes">
        {recent.map((absence) => <AbsenceCard key={absence.absenceId} absence={absence} />)}
      </Section>}
    </>}
  </>
}

// Titre de section en petites majuscules corail (« À VENIR » de la maquette).
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mb-6">
    <h2 className="mb-3 font-sans text-[12px] font-semibold uppercase tracking-[0.12em] text-ring">{title}</h2>
    <div className="grid gap-3">{children}</div>
  </section>
}

// Carte d'une absence : période, motif, état du justificatif ; toute la carte mène au détail.
function AbsenceCard({ absence }: { absence: Absence }) {
  return <Link to={`/absences/${absence.absenceId}`} className="flex items-start gap-3 rounded-card border border-border bg-card p-5">
    <div className="min-w-0 flex-1">
      <p className="font-sans text-lg font-semibold">{formatPeriod(absence.startDate, absence.endDate)}</p>
      <Tag tone={reasonTones[absence.reason]} className="mt-3">{reasonLabels[absence.reason]}</Tag>
      {/* Une absence injustifiée n'attend pas de justificatif : on n'affiche rien. */}
      {absence.requiresDocument && <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
        {absence.documentReceivedAt
          ? <><Check size={17} aria-hidden="true" />Justificatif reçu</>
          : <><Clock size={17} aria-hidden="true" />Justificatif attendu</>}
      </p>}
    </div>
    <ChevronRight size={22} className="mt-1 shrink-0 text-primary" aria-hidden="true" />
  </Link>
}
