// Routes HTTP de F3 Absences, montées sur /api/absences dans le service users (routes/index.ts).
//
// Chaque route : 1) lit et valide la requête, 2) vérifie les droits par rôle,
// 3) appelle les règles (absences.rules.ts) et la base (absences.repository.ts).
// La date du jour est toujours calculée ici, à l'heure de Paris, puis passée aux règles.

import { Router } from "express";

import { AppError } from "../../errors/app-error.js";
import { actorOf, requireRole, type Actor } from "../auth/auth.js";
import {
  asyncHandler, optionalBoolean, optionalString, parseId,
  readObject, rejectUnknownFields, requiredPositiveInteger
} from "../shared/http-utils.js";
import {
  canAccessChild, createAbsence, deleteAbsence, findAbsence, listChildAbsences,
  listTodayAbsences, setDocumentReceived, updateAbsenceEndDate, type Absence
} from "./absences.repository.js";
import { addDays, canCancel, canRecordDocument, todayInParis, type AbsenceReason } from "./absences.rules.js";

const reasons: AbsenceReason[] = ["ILLNESS", "APPOINTMENT", "UNJUSTIFIED"];

// Rôles de l'équipe : tous sauf PARENT.
const staffRoles = ["DAYCARE_ADMIN", "EJE", "AUXILIARY"] as const;

// Vérifie qu'un champ est une vraie date « AAAA-MM-JJ » : le format seul laisserait passer
// « 2026-02-30 », d'où la relecture par Date (qui la transformerait en 2 mars).
function requiredDate(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new AppError(`Le champ ${key} doit être une date au format AAAA-MM-JJ.`, 400);
  }
  return value;
}

// Charge une absence et vérifie que l'utilisateur a accès à l'enfant (RG1, RG2).
// Même réponse 404 si l'absence n'existe pas ou si elle n'est pas accessible.
async function accessibleAbsence(actor: Actor, rawId: unknown): Promise<Absence> {
  const absence = await findAbsence(parseId(rawId));
  if (!absence || !await canAccessChild(actor, absence.childId)) throw new AppError("Absence introuvable.", 404);
  return absence;
}

export const absencesRouter = Router();

// Absents du jour de la crèche (US5) : réservé à l'équipe. Déclarée avant « /:id »
// pour que « today » ne soit pas lu comme un identifiant.
absencesRouter.get("/today", asyncHandler(async (_request, response) => {
  const actor = actorOf(response.locals);
  requireRole(actor, ...staffRoles);
  response.status(200).json(await listTodayAbsences(actor.daycareId, todayInParis()));
}));

// Absences d'un enfant (US2, US8). Un parent voit les absences à venir ou en cours ; l'équipe voit
// aussi celles finies depuis moins de 7 jours, pour pouvoir noter un justificatif (RG11).
absencesRouter.get("/", asyncHandler(async (request, response) => {
  const actor = actorOf(response.locals);
  const childId = parseId(request.query.childId);
  if (!await canAccessChild(actor, childId)) throw new AppError("Enfant introuvable.", 404);
  const today = todayInParis();
  const fromDate = actor.role === "PARENT" ? today : addDays(today, -7);
  response.status(200).json(await listChildAbsences(childId, fromDate));
}));

// Une absence (écran de détail P11 / S12), avec les mêmes droits que la liste (RG1, RG2).
absencesRouter.get("/:id", asyncHandler(async (request, response) => {
  response.status(200).json(await accessibleAbsence(actorOf(response.locals), request.params.id));
}));

// Déclaration (US1 parent, US6 équipe). Les règles RG3 à RG8 sont appliquées par le repository.
absencesRouter.post("/", asyncHandler(async (request, response) => {
  const actor = actorOf(response.locals);
  const body = readObject(request.body);
  rejectUnknownFields(body, ["childId", "reason", "startDate", "endDate", "comment"]);
  const reason = body.reason;
  if (typeof reason !== "string" || !reasons.includes(reason as AbsenceReason)) {
    throw new AppError("Le champ reason doit valoir ILLNESS, APPOINTMENT ou UNJUSTIFIED.", 400);
  }
  // Commentaire vide = pas de commentaire (RG7 le refusera pour une absence injustifiée).
  const comment = optionalString(body, "comment", 500, true) || null;
  const absence = await createAbsence(actor, {
    childId: requiredPositiveInteger(body, "childId"),
    reason: reason as AbsenceReason,
    startDate: requiredDate(body, "startDate"),
    endDate: requiredDate(body, "endDate"),
    comment
  }, todayInParis());
  response.status(201).json(absence);
}));

// Modification : soit la date de fin (US4, US8), soit le justificatif (US7), une seule à la fois
// car les droits diffèrent (le justificatif est réservé à l'équipe).
absencesRouter.patch("/:id", asyncHandler(async (request, response) => {
  const actor = actorOf(response.locals);
  const body = readObject(request.body);
  rejectUnknownFields(body, ["endDate", "documentReceived"]);
  if (Object.keys(body).length !== 1) throw new AppError("Fournir endDate ou documentReceived (un seul).", 400);
  const absence = await accessibleAbsence(actor, request.params.id);
  const today = todayInParis();

  if (body.endDate !== undefined) {
    // RG10, RG4 et RG8 sont vérifiés sous verrou par le repository.
    response.status(200).json(await updateAbsenceEndDate(actor, absence, requiredDate(body, "endDate"), today));
    return;
  }

  // RG11 : équipe seulement, motif avec justificatif, pendant l'absence ou dans les 7 jours suivants.
  requireRole(actor, ...staffRoles);
  const received = optionalBoolean(body, "documentReceived")!;
  if (!canRecordDocument({ ...absence, today })) {
    throw new AppError("Le justificatif ne peut être noté que pendant l'absence ou dans les 7 jours qui suivent, pour une maladie ou un rendez-vous.", 400);
  }
  response.status(200).json(await setDocumentReceived(absence.absenceId, received));
}));

// Annulation (US3, US8) : seulement si l'absence n'a pas commencé (RG9).
absencesRouter.delete("/:id", asyncHandler(async (request, response) => {
  const actor = actorOf(response.locals);
  const absence = await accessibleAbsence(actor, request.params.id);
  if (!canCancel(absence.startDate, todayInParis())) {
    throw new AppError("Une absence déjà commencée ne peut pas être annulée.", 400);
  }
  await deleteAbsence(absence.absenceId);
  response.status(204).send();
}));
