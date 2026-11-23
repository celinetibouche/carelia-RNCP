// Règles métier de F3 Absences (docs/besoins.md, RG3 à RG11).
//
// Ce fichier ne touche ni à la base ni à HTTP : chaque fonction reçoit ce dont elle a besoin
// (dont la date du jour) et lève une AppError si la règle n'est pas respectée. On peut donc
// tester toutes les règles à n'importe quelle date, sans MySQL (voir unit.test.ts).
//
// Les dates sont des chaînes « AAAA-MM-JJ » : c'est le format des colonnes DATE de MySQL, et
// deux dates dans ce format se comparent directement comme des chaînes ("2026-11-23" < "2026-12-01").
// Les droits d'accès (RG1 : ses enfants, RG2 : sa crèche) sont vérifiés dans les routes, avec la base.

import { AppError } from "../../errors/app-error.js";

// Codes des motifs, identiques à la table absence_reasons (migration 008).
export type AbsenceReason = "ILLNESS" | "APPOINTMENT" | "UNJUSTIFIED";

export type DeclaredBy = "PARENT" | "STAFF";

// Période déjà enregistrée pour l'enfant, utilisée pour le contrôle de chevauchement (RG8).
export type ExistingPeriod = { absenceId: number; startDate: string; endDate: string };

// La crèche est en France : « aujourd'hui » est le jour à Paris, pas en UTC (la base et le
// serveur sont en UTC : à 0 h 30 heure de Paris, il est encore la veille en UTC).
// Le format suédois (sv-SE) donne directement « AAAA-MM-JJ ».
export function todayInParis(now: Date = new Date()): string {
  return now.toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
}

// Ajoute (ou retire) des jours à une date « AAAA-MM-JJ ». Calcul en UTC pour éviter
// les décalages dus aux changements d'heure.
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// Nombre de jours d'absence, bornes comprises (affiché « 2 jours d'absence »).
export function absenceLength(startDate: string, endDate: string): number {
  const toTime = (date: string) => Date.parse(`${date}T00:00:00Z`);
  return Math.round((toTime(endDate) - toTime(startDate)) / 86_400_000) + 1;
}

// RG8 : deux périodes se chevauchent si chacune commence avant la fin de l'autre (bornes comprises).
// ignoreId permet, lors d'une modification, de ne pas comparer l'absence avec elle-même.
export function assertNoOverlap(startDate: string, endDate: string, existing: ExistingPeriod[], ignoreId?: number): void {
  const overlap = existing.some((period) =>
    period.absenceId !== ignoreId && period.startDate <= endDate && startDate <= period.endDate);
  if (overlap) throw new AppError("Cet enfant a déjà une absence sur ces dates.", 409, "ABSENCE_OVERLAP");
}

// Contrôles d'une nouvelle absence (US1 pour un parent, US6 pour l'équipe).
export function assertCanDeclare(input: {
  reason: AbsenceReason;
  startDate: string;
  endDate: string;
  comment: string | null;
  declaredBy: DeclaredBy;
  today: string;
}): void {
  // RG3 : pas de déclaration après coup.
  if (input.startDate < input.today) throw new AppError("La date de début ne peut pas être passée.", 400);
  // RG4 : aussi garanti par la contrainte CHECK de la table ; vérifié ici pour un message clair.
  if (input.endDate < input.startDate) throw new AppError("La date de fin ne peut pas précéder la date de début.", 400);
  // RG5 : maladie et rendez-vous peuvent commencer aujourd'hui, RG3 suffit donc pour eux.
  if (input.reason === "UNJUSTIFIED") {
    // RG7 : une absence injustifiée doit être expliquée.
    if (!input.comment?.trim()) throw new AppError("Un commentaire est obligatoire pour une absence injustifiée.", 400);
    // RG6, interprété en jours (décision du 23/11) : un parent déclare au plus tard l'avant-veille,
    // donc le début est au moins 2 jours après aujourd'hui. L'équipe n'a pas ce délai.
    if (input.declaredBy === "PARENT" && input.startDate < addDays(input.today, 2)) {
      throw new AppError("Une absence injustifiée doit être déclarée au moins 48 h avant (au plus tard l'avant-veille).", 400);
    }
  }
}

// RG9 : on n'annule qu'une absence qui n'a pas commencé (début après aujourd'hui).
export function canCancel(startDate: string, today: string): boolean {
  return startDate > today;
}

// RG10 : la date de fin se modifie seulement si elle est à plus de 24 h,
// c'est-à-dire ni aujourd'hui ni demain (même lecture en jours que RG6).
export function canChangeEndDate(endDate: string, today: string): boolean {
  return endDate >= addDays(today, 2);
}

// Contrôles d'une nouvelle date de fin (US4) : RG10, puis RG4. RG8 est vérifié à part
// (assertNoOverlap) car il demande les autres absences de l'enfant.
export function assertCanChangeEndDate(current: { startDate: string; endDate: string }, newEndDate: string, today: string): void {
  if (!canChangeEndDate(current.endDate, today)) {
    throw new AppError("La date de fin ne peut plus être modifiée (elle est aujourd'hui ou demain).", 400);
  }
  if (newEndDate < current.startDate) throw new AppError("La date de fin ne peut pas précéder la date de début.", 400);
  // Raccourcir l'absence dans le passé reviendrait à la modifier après coup (même esprit que RG3).
  if (newEndDate < today) throw new AppError("La nouvelle date de fin ne peut pas être passée.", 400);
}

// RG11 : seule l'équipe enregistre un justificatif (vérifié dans la route), seulement pour un motif
// qui en demande un, entre le début de l'absence et 7 jours après sa fin.
export function canRecordDocument(input: { requiresDocument: boolean; startDate: string; endDate: string; today: string }): boolean {
  return input.requiresDocument
    && input.today >= input.startDate
    && input.today <= addDays(input.endDate, 7);
}
