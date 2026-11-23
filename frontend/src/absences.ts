import type { AbsenceReason } from './api.ts'
import type { TagTone } from './components/ui/Tag.tsx'

// Outils partagés par les écrans F3 Absences (liste, déclaration, détail, absents du jour).

// Motifs : libellé français et ton d'étiquette de la maquette (Maladie corail, Rendez-vous sable, Injustifiée rouge).
export const reasonLabels: Record<AbsenceReason, string> = {
  ILLNESS: 'Maladie',
  APPOINTMENT: 'Rendez-vous',
  UNJUSTIFIED: 'Injustifiée',
}
export const reasonTones: Record<AbsenceReason, TagTone> = {
  ILLNESS: 'coral',
  APPOINTMENT: 'sand',
  UNJUSTIFIED: 'red',
}
export const reasonOrder: AbsenceReason[] = ['ILLNESS', 'APPOINTMENT', 'UNJUSTIFIED']

// Date du jour à Paris en "AAAA-MM-JJ", comme le back-end (le format suédois donne cet ordre).
export function todayInParis(now: Date = new Date()): string {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' })
}

// Ajoute des jours à une date "AAAA-MM-JJ" (calcul en UTC, sans effet des changements d'heure).
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

// Nombre de jours, bornes comprises : "2 jours d'absence".
export function absenceLength(startDate: string, endDate: string): number {
  return Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1
}

const dayMonthYear = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayMonth = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })

// Période lisible, sans répéter le mois ou l'année quand ils sont communs (comme la maquette) :
// "4 décembre 2026", "18–19 novembre 2026", "28 novembre – 2 décembre 2026", "30 décembre 2026 – 2 janvier 2027".
export function formatPeriod(startDate: string, endDate: string): string {
  const start = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  if (startDate === endDate) return dayMonthYear.format(start)
  if (startDate.slice(0, 7) === endDate.slice(0, 7)) return `${start.getUTCDate()}–${dayMonthYear.format(end)}`
  if (startDate.slice(0, 4) === endDate.slice(0, 4)) return `${dayMonth.format(start)} – ${dayMonthYear.format(end)}`
  return `${dayMonthYear.format(start)} – ${dayMonthYear.format(end)}`
}

// Copies des règles du back-end (absences.rules.ts), utilisées seulement pour afficher ou masquer
// les boutons. Le serveur refait toujours le contrôle : le front ne décide de rien.
// RG9 : annuler seulement avant le début.
export function canCancel(startDate: string, today: string): boolean {
  return startDate > today
}
// RG10 : modifier la fin seulement si elle n'est ni aujourd'hui ni demain.
export function canChangeEndDate(endDate: string, today: string): boolean {
  return endDate >= addDays(today, 2)
}
// RG11 : justificatif pendant l'absence ou dans les 7 jours qui suivent, pour un motif qui en demande un.
export function canRecordDocument(absence: { requiresDocument: boolean; startDate: string; endDate: string }, today: string): boolean {
  return absence.requiresDocument && today >= absence.startDate && today <= addDays(absence.endDate, 7)
}
