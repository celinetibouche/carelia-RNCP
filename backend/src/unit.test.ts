import assert from "node:assert/strict";
import { test } from "node:test";
import mysql from "mysql2/promise";
import type { NextFunction, Request, Response } from "express";

import { AppError } from "./errors/app-error.js";
import { toDatabaseError } from "./errors/database-error.js";
import { database } from "./middlewares/config/database.js";
import { migrate } from "./migrate.js";
import { generatedSummary } from "./modules/reports/reports.routes.js";
import {
  absenceLength, addDays, assertCanChangeEndDate, assertCanDeclare, assertNoOverlap,
  canCancel, canChangeEndDate, canRecordDocument, todayInParis
} from "./modules/absences/absences.rules.js";
import { errorHandler } from "./middlewares/error-handler.js";
import {
  asyncHandler, optionalBoolean, optionalPositiveInteger, optionalString,
  optionalTime, parseId, readObject, rejectUnknownFields,
  requiredPositiveInteger, requiredString, requiredTime
} from "./modules/shared/http-utils.js";
import {
  executeStatement, normalizeTime, requireUpdate, selectRows
} from "./modules/shared/repository-utils.js";

function badRequest(action: () => unknown): void {
  assert.throws(action, (error: unknown) => error instanceof AppError && error.statusCode === 400);
}

test("les codes MySQL sont traduits en réponses stables", async (t) => {
  for (const [code, status] of [
    ["ER_DUP_ENTRY", 409],
    ["ER_NO_REFERENCED_ROW_2", 409],
    ["ER_ROW_IS_REFERENCED_2", 409],
    ["ER_BAD_NULL_ERROR", 400],
    ["ER_DATA_TOO_LONG", 400],
    ["ER_TRUNCATED_WRONG_VALUE", 400],
    ["ER_CHECK_CONSTRAINT_VIOLATED", 400],
    ["ER_UNKNOWN_ERROR", 500]
  ] as const) {
    await t.test(code, () => {
      const converted = toDatabaseError(Object.assign(new Error("SQL detail"), { code }));
      assert.equal(converted.statusCode, status);
      assert.equal(converted.code, code);
      assert.doesNotMatch(converted.message, /SQL detail/);
    });
  }

  const existing = new AppError("Déjà traitée", 422);
  assert.equal(toDatabaseError(existing), existing);
  assert.equal(toDatabaseError({ code: 123 }).statusCode, 500);
});

test("les erreurs SQL des lectures et écritures passent par la traduction", async (t) => {
  const failure = Object.assign(new Error("SQL detail"), { code: "ER_DUP_ENTRY" });
  const mocked = t.mock.method(database, "execute", async () => { throw failure; });
  try {
    await assert.rejects(selectRows("SELECT 1"), (error: unknown) =>
      error instanceof AppError && error.statusCode === 409 && error.code === "ER_DUP_ENTRY");
    await assert.rejects(executeStatement("INSERT INTO example VALUES (1)"), (error: unknown) =>
      error instanceof AppError && error.statusCode === 409 && error.code === "ER_DUP_ENTRY");
  } finally {
    mocked.mock.restore();
  }
});

test("les identifiants et objets de requête rejettent les formats ambigus", async (t) => {
  assert.equal(parseId("42"), 42);
  for (const value of [undefined, 1, "0", "01", "1.0", "1abc", "9007199254740992"]) {
    await t.test(`id ${String(value)}`, () => badRequest(() => parseId(value)));
  }
  assert.deepEqual(readObject({ name: "A" }), { name: "A" });
  for (const value of [null, undefined, [], "texte"]) badRequest(() => readObject(value));
  rejectUnknownFields({ name: "A" }, ["name"]);
  badRequest(() => rejectUnknownFields({ unexpected: true }, ["name"]));
});

test("les champs texte, nombres, booléens et horaires sont validés", () => {
  assert.equal(requiredString({ name: "  Ada  " }, "name", 10), "Ada");
  badRequest(() => requiredString({ name: " " }, "name", 10));
  badRequest(() => requiredString({ name: "trop long" }, "name", 3));
  assert.equal(optionalString({}, "name", 10), undefined);
  assert.equal(optionalString({ name: null }, "name", 10, true), null);
  assert.equal(optionalString({ name: "  ok " }, "name", 10), "ok");
  badRequest(() => optionalString({ name: null }, "name", 10));
  badRequest(() => optionalString({ name: "too long" }, "name", 2));

  assert.equal(requiredPositiveInteger({ id: 7 }, "id"), 7);
  for (const id of [0, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1]) {
    badRequest(() => requiredPositiveInteger({ id }, "id"));
  }
  assert.equal(optionalPositiveInteger({}, "id"), undefined);
  assert.equal(optionalPositiveInteger({ id: 7 }, "id"), 7);
  badRequest(() => optionalPositiveInteger({ id: 0 }, "id"));
  assert.equal(optionalBoolean({}, "active"), undefined);
  assert.equal(optionalBoolean({ active: false }, "active"), false);
  badRequest(() => optionalBoolean({ active: "false" }, "active"));

  assert.equal(requiredTime({ time: "09:05" }, "time"), "09:05");
  assert.equal(requiredTime({ time: "23:59:59" }, "time"), "23:59:59");
  badRequest(() => requiredTime({ time: "24:00" }, "time"));
  assert.equal(optionalTime({}, "time"), undefined);
  assert.equal(optionalTime({ time: "09:05" }, "time"), "09:05");
  badRequest(() => optionalTime({ time: "09:60" }, "time"));
  assert.equal(normalizeTime("09:05"), "09:05:00");
  assert.equal(normalizeTime("09:05:20"), "09:05:20");
  requireUpdate(["name = ?"]);
  badRequest(() => requireUpdate([]));
});

test("le gestionnaire d'erreur ne divulgue pas les détails internes", () => {
  let status = 0;
  let body: unknown;
  const response = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  const call = (error: unknown) => errorHandler(error, {} as Request, response, (() => {}) as NextFunction);

  call(new AppError("Conflit", 409, "ER_DUP_ENTRY"));
  assert.equal(status, 409);
  assert.deepEqual(body, { error: "Conflit", code: "ER_DUP_ENTRY" });

  const syntax = Object.assign(new SyntaxError("Invalid JSON"), { type: "entity.parse.failed" });
  call(syntax);
  assert.equal(status, 400);
  assert.deepEqual(body, { error: "Le corps de la requête doit être un objet JSON valide." });

  const originalError = console.error;
  console.error = () => {};
  try {
    call(new Error("secret database detail"));
    assert.equal(status, 500);
    assert.deepEqual(body, { error: "Erreur interne du serveur" });
    call("unexpected error");
    assert.equal(status, 500);
    assert.deepEqual(body, { error: "Erreur interne du serveur" });
  } finally {
    console.error = originalError;
  }
});

test("asyncHandler transmet un rejet au middleware suivant", async () => {
  const failure = new Error("rejet");
  let received: unknown;
  const handler = asyncHandler(async () => { throw failure; });
  handler({} as Request, {} as Response, (error: unknown) => { received = error; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(received, failure);
});

test("la migration libère sa connexion si le verrou est indisponible", async (context) => {
  const calls: string[] = [];
  const connection = {
    query: async (sql: string) => {
      calls.push(sql);
      return sql.includes("GET_LOCK") ? [[{ acquired: 0 }]] : [[]];
    },
    end: async () => { calls.push("end"); }
  };
  const mocked = context.mock.method(mysql, "createConnection", async () => connection as never);
  try { await assert.rejects(migrate(), /Verrou de migration indisponible/); }
  finally { mocked.mock.restore(); }
  assert.ok(calls.some((sql) => sql.includes("RELEASE_LOCK")));
  assert.equal(calls.at(-1), "end");
});

test("le résumé automatique gère une journée vide et des observations variées", () => {
  const base = {
    firstName: "Lina", meals: [], moods: [], naps: [], activities: [], diaperChanges: [], parentNote: null
  } as unknown as Parameters<typeof generatedSummary>[0];
  assert.equal(generatedSummary(base), "La journée de Lina.");
  const detailed = {
    ...base,
    meals: [{ kind: "SNACK", intake: "NONE", label: null }],
    moods: [{ moodLabel: "INCONNU" }, { moodLabel: "CALM" }, {}],
    naps: [{ startTime: "13:00:00", endTime: "14:00:00" }],
    activities: ["Lecture"],
    diaperChanges: [{}, {}],
    parentNote: "Bon après-midi."
  } as unknown as Parameters<typeof generatedSummary>[0];
  const summary = generatedSummary(detailed);
  assert.match(summary, /snack \(refusé\)/);
  assert.match(summary, /INCONNU, calme, observation/);
  assert.match(summary, /13:00–14:00/);
  assert.match(summary, /Lecture/);
  assert.match(summary, /2 changes/);
  assert.match(summary, /Bon après-midi/);
});

// --- F3 Absences : règles métier (absences.rules.ts) ---
// Date du jour fixée pour que les tests donnent le même résultat quel que soit le jour où on les lance.
const TODAY = "2026-11-23";

// Vérifie qu'une règle refuse avec le code HTTP attendu (400 par défaut, 409 pour un conflit).
function refused(action: () => unknown, statusCode = 400): void {
  assert.throws(action, (error: unknown) => error instanceof AppError && error.statusCode === statusCode);
}

test("absences : la date du jour est celle de Paris et les calculs de dates sont justes", () => {
  // 23 h 30 UTC le 23/11 = 0 h 30 le 24/11 à Paris (UTC+1 en hiver).
  assert.equal(todayInParis(new Date("2026-11-23T23:30:00Z")), "2026-11-24");
  assert.equal(todayInParis(new Date("2026-11-23T12:00:00Z")), "2026-11-23");
  assert.equal(addDays("2026-11-30", 1), "2026-12-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(absenceLength("2026-11-18", "2026-11-19"), 2);
  assert.equal(absenceLength("2026-11-18", "2026-11-18"), 1);
});

test("absences : contrôles d'une déclaration (RG3 à RG7)", () => {
  const base = { reason: "ILLNESS" as const, startDate: TODAY, endDate: TODAY, comment: null, declaredBy: "PARENT" as const, today: TODAY };
  // RG3 : pas de date passée.
  refused(() => assertCanDeclare({ ...base, startDate: addDays(TODAY, -1) }));
  // RG4 : la fin ne précède pas le début.
  refused(() => assertCanDeclare({ ...base, startDate: addDays(TODAY, 3), endDate: addDays(TODAY, 2) }));
  // RG5 : maladie ou rendez-vous le jour même, acceptés.
  assert.doesNotThrow(() => assertCanDeclare(base));
  assert.doesNotThrow(() => assertCanDeclare({ ...base, reason: "APPOINTMENT" }));

  const unjustified = { ...base, reason: "UNJUSTIFIED" as const, comment: "Vacances chez les grands-parents" };
  // RG7 : commentaire obligatoire (vide ou espaces = absent).
  refused(() => assertCanDeclare({ ...unjustified, startDate: addDays(TODAY, 5), endDate: addDays(TODAY, 5), comment: "   " }));
  // RG6 : un parent déclare au plus tard l'avant-veille.
  refused(() => assertCanDeclare({ ...unjustified, startDate: addDays(TODAY, 1), endDate: addDays(TODAY, 1) }));
  assert.doesNotThrow(() => assertCanDeclare({ ...unjustified, startDate: addDays(TODAY, 2), endDate: addDays(TODAY, 2) }));
  // RG6 : l'équipe n'a pas ce délai (appel tardif d'un parent).
  assert.doesNotThrow(() => assertCanDeclare({ ...unjustified, declaredBy: "STAFF", startDate: addDays(TODAY, 1), endDate: addDays(TODAY, 1) }));
});

test("absences : pas de chevauchement pour un même enfant (RG8)", () => {
  const existing = [{ absenceId: 1, startDate: "2026-12-01", endDate: "2026-12-03" }];
  // Un seul jour en commun suffit à refuser, avec un conflit (409).
  refused(() => assertNoOverlap("2026-12-03", "2026-12-05", existing), 409);
  refused(() => assertNoOverlap("2026-11-28", "2026-12-01", existing), 409);
  // Périodes qui se suivent sans jour commun : acceptées.
  assert.doesNotThrow(() => assertNoOverlap("2026-12-04", "2026-12-05", existing));
  assert.doesNotThrow(() => assertNoOverlap("2026-11-28", "2026-11-30", existing));
  // En modification, l'absence n'est pas comparée avec elle-même.
  assert.doesNotThrow(() => assertNoOverlap("2026-12-01", "2026-12-06", existing, 1));
});

test("absences : annulation seulement avant le début (RG9)", () => {
  assert.equal(canCancel(TODAY, TODAY), false);
  assert.equal(canCancel(addDays(TODAY, -2), TODAY), false);
  assert.equal(canCancel(addDays(TODAY, 1), TODAY), true);
});

test("absences : modification de la date de fin (RG10)", () => {
  // Fin aujourd'hui ou demain : trop tard ; à partir d'après-demain : possible.
  assert.equal(canChangeEndDate(TODAY, TODAY), false);
  assert.equal(canChangeEndDate(addDays(TODAY, 1), TODAY), false);
  assert.equal(canChangeEndDate(addDays(TODAY, 2), TODAY), true);

  const current = { startDate: addDays(TODAY, 3), endDate: addDays(TODAY, 5) };
  assert.doesNotThrow(() => assertCanChangeEndDate(current, addDays(TODAY, 8), TODAY));
  // RG4 : la nouvelle fin ne précède pas le début.
  refused(() => assertCanChangeEndDate(current, addDays(TODAY, 2), TODAY));
  // Fin actuelle demain : modification refusée.
  refused(() => assertCanChangeEndDate({ startDate: TODAY, endDate: addDays(TODAY, 1) }, addDays(TODAY, 4), TODAY));
});

test("absences : justificatif reçu pendant l'absence et jusqu'à 7 jours après (RG11)", () => {
  const illness = { requiresDocument: true, startDate: "2026-11-10", endDate: "2026-11-16" };
  assert.equal(canRecordDocument({ ...illness, today: "2026-11-09" }), false);
  assert.equal(canRecordDocument({ ...illness, today: "2026-11-10" }), true);
  assert.equal(canRecordDocument({ ...illness, today: "2026-11-23" }), true);
  assert.equal(canRecordDocument({ ...illness, today: "2026-11-24" }), false);
  // Absence injustifiée : jamais de justificatif.
  assert.equal(canRecordDocument({ ...illness, requiresDocument: false, today: "2026-11-12" }), false);
});
