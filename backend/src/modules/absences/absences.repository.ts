// Accès à la base pour F3 Absences (tables absences et absence_reasons, migration 008).
//
// Répartition des rôles :
// - absences.rules.ts : les règles métier, sans base ;
// - ce fichier : les requêtes SQL, et les transactions quand une règle dépend de la base (RG8) ;
// - absences.routes.ts : la lecture de la requête HTTP et les droits par rôle.

import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";

import { AppError } from "../../errors/app-error.js";
import { toDatabaseError } from "../../errors/database-error.js";
import { database } from "../../middlewares/config/database.js";
import type { Actor } from "../auth/auth.js";
import { executeStatement, selectRows } from "../shared/repository-utils.js";
import {
  assertCanChangeEndDate, assertCanDeclare, assertNoOverlap,
  type AbsenceReason, type ExistingPeriod
} from "./absences.rules.js";

// Absence telle que l'API la renvoie au front : motif en code, nom de l'enfant et du déclarant
// déjà joints pour éviter au front une requête par ligne.
export type Absence = {
  absenceId: number;
  childId: number;
  childFirstName: string;
  childLastName: string;
  reason: AbsenceReason;
  requiresDocument: boolean;
  startDate: string;
  endDate: string;
  comment: string | null;
  declaredByName: string | null;
  declaredAt: Date;
  documentReceivedAt: Date | null;
};

export type AbsenceReasonRow = { reasonId: number; label: AbsenceReason; requiresDocument: boolean };

export type CreateAbsenceInput = {
  childId: number;
  reason: AbsenceReason;
  startDate: string;
  endDate: string;
  comment: string | null;
};

type AbsenceRow = RowDataPacket & Absence;
type ChildRow = RowDataPacket & { childId: number };

// DATE_FORMAT renvoie les dates en « AAAA-MM-JJ » : sans lui, mysql2 les transforme en objets Date
// à minuit UTC, et les comparaisons de absences.rules.ts ne fonctionneraient plus.
// requires_document est un BOOLEAN MySQL (0 ou 1) : « = 1 » le convertit en vrai booléen côté JS.
const absenceSelect = `
  SELECT a.absence_id AS absenceId, a.child_id AS childId,
         c.first_name AS childFirstName, c.last_name AS childLastName,
         r.label AS reason, (r.requires_document = 1) AS requiresDocument,
         DATE_FORMAT(a.start_date, '%Y-%m-%d') AS startDate,
         DATE_FORMAT(a.end_date, '%Y-%m-%d') AS endDate,
         a.comment,
         CONCAT(u.first_name, ' ', u.last_name) AS declaredByName,
         a.declared_at AS declaredAt, a.document_received_at AS documentReceivedAt
  FROM absences a
  JOIN children c ON c.child_id = a.child_id
  JOIN absence_reasons r ON r.reason_id = a.reason_id
  LEFT JOIN users u ON u.user_id = a.declared_by`;

// Convertit le 0/1 de MySQL en booléen (le reste de la ligne est déjà au bon format).
function toAbsence(row: AbsenceRow): Absence {
  return { ...row, requiresDocument: Boolean(row.requiresDocument) };
}

// Motifs pour les listes déroulantes du front (ajoutés à /api/references).
export async function listAbsenceReasons(): Promise<AbsenceReasonRow[]> {
  const rows = await selectRows<RowDataPacket & AbsenceReasonRow>(
    `SELECT reason_id AS reasonId, label, (requires_document = 1) AS requiresDocument
     FROM absence_reasons ORDER BY reason_id`
  );
  return rows.map((row) => ({ ...row, requiresDocument: Boolean(row.requiresDocument) }));
}

// RG1 et RG2 : l'enfant doit être actif et dans la crèche de l'utilisateur ; un parent doit en plus
// lui être lié. Renvoie false sinon. Avec lock = true, la ligne de l'enfant est verrouillée
// jusqu'à la fin de la transaction (voir withChildLocked).
export async function canAccessChild(actor: Actor, childId: number, connection?: PoolConnection, lock = false): Promise<boolean> {
  const rows = await selectRows<ChildRow>(
    `SELECT c.child_id AS childId FROM children c
     WHERE c.child_id = ? AND c.daycare_id = ? AND c.is_active = 1
       AND (? <> 'PARENT' OR EXISTS
         (SELECT 1 FROM parent_child_links l WHERE l.child_id = c.child_id AND l.parent_id = ?))
     ${lock ? "FOR UPDATE" : ""}`,
    [childId, actor.daycareId, actor.role, actor.userId], connection
  );
  return rows.length > 0;
}

// Absences d'un enfant qui finissent à partir de fromDate, de la plus proche à la plus lointaine.
// La route choisit fromDate : aujourd'hui pour un parent (absences à venir, US2), 7 jours plus tôt
// pour l'équipe (elle doit encore voir les absences récentes pour noter un justificatif, RG11).
export async function listChildAbsences(childId: number, fromDate: string): Promise<Absence[]> {
  const rows = await selectRows<AbsenceRow>(
    `${absenceSelect} WHERE a.child_id = ? AND a.end_date >= ? ORDER BY a.start_date`,
    [childId, fromDate]
  );
  return rows.map(toAbsence);
}

// Absents du jour d'une crèche (US5), triés par prénom pour l'appel du matin.
export async function listTodayAbsences(daycareId: number, today: string): Promise<Absence[]> {
  const rows = await selectRows<AbsenceRow>(
    `${absenceSelect} WHERE c.daycare_id = ? AND c.is_active = 1 AND a.start_date <= ? AND a.end_date >= ?
     ORDER BY c.first_name, c.last_name`,
    [daycareId, today, today]
  );
  return rows.map(toAbsence);
}

export async function findAbsence(absenceId: number, connection?: PoolConnection): Promise<Absence | null> {
  const rows = await selectRows<AbsenceRow>(`${absenceSelect} WHERE a.absence_id = ?`, [absenceId], connection);
  return rows[0] ? toAbsence(rows[0]) : null;
}

// Périodes déjà enregistrées pour l'enfant, pour le contrôle de chevauchement (RG8).
async function childPeriods(childId: number, connection: PoolConnection): Promise<ExistingPeriod[]> {
  return selectRows<RowDataPacket & ExistingPeriod>(
    `SELECT absence_id AS absenceId, DATE_FORMAT(start_date, '%Y-%m-%d') AS startDate,
            DATE_FORMAT(end_date, '%Y-%m-%d') AS endDate
     FROM absences WHERE child_id = ?`,
    [childId], connection
  );
}

// RG8 en cas d'accès simultanés : si deux personnes déclarent en même temps pour le même enfant,
// les deux pourraient vérifier « pas de chevauchement » avant que l'autre n'ait inséré, et les deux
// absences seraient enregistrées. On ouvre donc une transaction et on verrouille la ligne de l'enfant
// (SELECT … FOR UPDATE) : la seconde demande attend la fin de la première, puis voit son absence.
// Le verrou porte sur un seul enfant : les déclarations pour les autres enfants ne sont pas bloquées.
async function withChildLocked<T>(actor: Actor, childId: number, work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  let connection: PoolConnection;
  try {
    connection = await database.getConnection();
  } catch (error) {
    throw toDatabaseError(error);
  }
  try {
    await connection.beginTransaction();
    // Le contrôle d'accès (RG1, RG2) pose aussi le verrou : un enfant inaccessible donne 404,
    // pour ne pas révéler à un parent l'existence d'un enfant qui n'est pas le sien.
    if (!await canAccessChild(actor, childId, connection, true)) throw new AppError("Enfant introuvable.", 404);
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// Déclaration d'une absence (US1 parent, US6 équipe).
export async function createAbsence(actor: Actor, input: CreateAbsenceInput, today: string): Promise<Absence> {
  // RG3 à RG7 ne dépendent pas de la base : vérifiées avant d'ouvrir la transaction.
  assertCanDeclare({ ...input, declaredBy: actor.role === "PARENT" ? "PARENT" : "STAFF", today });

  const absenceId = await withChildLocked(actor, input.childId, async (connection) => {
    assertNoOverlap(input.startDate, input.endDate, await childPeriods(input.childId, connection));
    // INSERT … SELECT : le motif est retrouvé par son code dans la même requête. Un code inconnu
    // n'insère aucune ligne (affectedRows = 0) ; la route limite déjà les valeurs, c'est une sécurité.
    const result = await executeStatement(
      `INSERT INTO absences (child_id, reason_id, declared_by, start_date, end_date, comment)
       SELECT ?, reason_id, ?, ?, ?, ? FROM absence_reasons WHERE label = ?`,
      [input.childId, actor.userId, input.startDate, input.endDate, input.comment, input.reason], connection
    );
    if (result.affectedRows === 0) throw new AppError("Motif d'absence inconnu.", 400);
    return result.insertId;
  });
  return (await findAbsence(absenceId))!;
}

// Modification de la date de fin (US4, US8) : RG10, RG4 et RG8 sous le même verrou que la création.
export async function updateAbsenceEndDate(actor: Actor, absence: Absence, newEndDate: string, today: string): Promise<Absence> {
  await withChildLocked(actor, absence.childId, async (connection) => {
    // Relecture sous verrou : l'absence a pu être modifiée ou annulée entre-temps.
    const current = await findAbsence(absence.absenceId, connection);
    if (!current) throw new AppError("Absence introuvable.", 404);
    assertCanChangeEndDate(current, newEndDate, today);
    assertNoOverlap(current.startDate, newEndDate, await childPeriods(current.childId, connection), current.absenceId);
    await executeStatement("UPDATE absences SET end_date = ? WHERE absence_id = ?", [newEndDate, current.absenceId], connection);
  });
  return (await findAbsence(absence.absenceId))!;
}

// Justificatif reçu ou non (US7). La route a déjà vérifié RG11 (équipe seulement, bon motif, bonne période).
// Décocher remet la date à NULL, pour corriger une erreur de saisie.
export async function setDocumentReceived(absenceId: number, received: boolean): Promise<Absence | null> {
  await executeStatement(
    "UPDATE absences SET document_received_at = IF(?, CURRENT_TIMESTAMP(3), NULL) WHERE absence_id = ?",
    [received ? 1 : 0, absenceId]
  );
  return findAbsence(absenceId);
}

// Annulation (US3) : l'absence est supprimée, comme décidé dans le MCD. La route a vérifié RG9.
export async function deleteAbsence(absenceId: number): Promise<void> {
  await executeStatement("DELETE FROM absences WHERE absence_id = ?", [absenceId]);
}
