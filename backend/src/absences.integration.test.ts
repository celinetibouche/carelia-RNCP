// Tests d'intégration de F3 Absences : vraie API Express + vrai MySQL (base isolée de
// compose.integration.yaml, jamais la base de dev). Chaque test crée ses propres crèche,
// comptes et enfants, avec un suffixe unique, pour ne dépendre d'aucune donnée existante.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import bcrypt from "bcrypt";
import type { ResultSetHeader, RowDataPacket } from "mysql2";

import { app } from "./app.js";
import { database } from "./middlewares/config/database.js";
import { migrate } from "./migrate.js";
import { addDays, todayInParis } from "./modules/absences/absences.rules.js";

type Result<T> = { status: number; body: T; cookie: string | null };
type Absence = { absenceId: number; childId: number; reason: string; endDate: string; documentReceivedAt: string | null };

// Appel HTTP vers l'API, avec le cookie de session si on en a un.
async function request<T = Record<string, unknown>>(
  base: string, path: string, method = "GET", data?: unknown, cookie?: string
): Promise<Result<T>> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(data === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  });
  return {
    status: response.status,
    body: response.status === 204 ? {} as T : await response.json() as T,
    cookie: response.headers.get("set-cookie")?.split(";")[0] ?? null
  };
}

// Vérifie le code HTTP ; en cas d'échec, le corps de la réponse s'affiche pour comprendre pourquoi.
function expectStatus<T>(result: Result<T>, status: number): T {
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}

test("F3 Absences : droits, règles métier et accès simultanés", async (t) => {
  await migrate();
  const suffix = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const hash = await bcrypt.hash("Test-Password-123!", 10);
  const [daycare] = await database.execute<ResultSetHeader>("INSERT INTO daycares (name) VALUES (?)", [`Absences ${suffix}`]);
  // Seconde crèche, pour vérifier qu'un membre de l'équipe ne voit pas les enfants d'une autre crèche (RG2).
  const [otherDaycare] = await database.execute<ResultSetHeader>("INSERT INTO daycares (name) VALUES (?)", [`Autre ${suffix}`]);
  const [roleRows] = await database.query<(RowDataPacket & { roleId: number; label: string })[]>("SELECT role_id AS roleId, label FROM roles");
  const roleId = (label: string) => roleRows.find((row) => row.label === label)!.roleId;

  async function user(roleName: string, name: string, daycareId = daycare.insertId) {
    const email = `${name}-${suffix}@carelia.test`;
    const [result] = await database.execute<ResultSetHeader>(
      `INSERT INTO users (daycare_id, role_id, email, password_hash, last_name, first_name)
       VALUES (?, ?, ?, ?, 'Test', ?)`, [daycareId, roleId(roleName), email, hash, name]
    );
    return { id: result.insertId, email };
  }
  async function child(firstName: string) {
    const [result] = await database.execute<ResultSetHeader>(
      "INSERT INTO children (daycare_id, first_name, last_name, birth_date) VALUES (?, ?, 'Test', '2024-05-01')",
      [daycare.insertId, firstName]
    );
    return result.insertId;
  }

  const staff = await user("EJE", "eje");
  const parent = await user("PARENT", "parent");
  const outsider = await user("DAYCARE_ADMIN", "outsider", otherDaycare.insertId);
  const leo = await child("Léo");     // enfant du parent
  const nina = await child("Nina");   // enfant de la même crèche, mais pas celui du parent
  await database.execute("INSERT INTO parent_child_links (child_id, parent_id, relationship) VALUES (?, ?, 'PARENT')", [leo, parent.id]);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const login = async (email: string) =>
    (await request(base, "/auth/login", "POST", { email, password: "Test-Password-123!" })).cookie!;

  // Les dates sont calculées à partir d'aujourd'hui (heure de Paris), comme le fait l'API.
  const today = todayInParis();
  const inDays = (days: number) => addDays(today, days);

  try {
    const staffCookie = await login(staff.email);
    const parentCookie = await login(parent.email);
    const outsiderCookie = await login(outsider.email);

    await t.test("droits : connexion requise, un parent ne voit que ses enfants (RG1), /today réservé à l'équipe", async () => {
      expectStatus(await request(base, `/absences?childId=${leo}`), 401);
      expectStatus(await request(base, `/absences?childId=${nina}`, "GET", undefined, parentCookie), 404);
      expectStatus(await request(base, "/absences", "POST",
        { childId: nina, reason: "ILLNESS", startDate: inDays(3), endDate: inDays(3) }, parentCookie), 404);
      expectStatus(await request(base, "/absences/today", "GET", undefined, parentCookie), 403);
      expectStatus(await request(base, `/absences?childId=${leo}`, "GET", undefined, parentCookie), 200);
    });

    await t.test("déclaration : maladie le jour même, visible dans les absents du jour et la liste de l'enfant", async () => {
      const created = expectStatus(await request<Absence>(base, "/absences", "POST",
        { childId: leo, reason: "ILLNESS", startDate: today, endDate: today, comment: "Fièvre" }, parentCookie), 201);
      assert.equal(created.reason, "ILLNESS");
      const absents = expectStatus(await request<Absence[]>(base, "/absences/today", "GET", undefined, staffCookie), 200);
      assert.ok(absents.some((item) => item.absenceId === created.absenceId));
      const list = expectStatus(await request<Absence[]>(base, `/absences?childId=${leo}`, "GET", undefined, parentCookie), 200);
      assert.ok(list.some((item) => item.absenceId === created.absenceId));
      // Détail : lisible par le parent de l'enfant ; identifiant inconnu → 404.
      const detail = expectStatus(await request<Absence>(base, `/absences/${created.absenceId}`, "GET", undefined, parentCookie), 200);
      assert.equal(detail.childId, leo);
      expectStatus(await request(base, "/absences/999999999", "GET", undefined, parentCookie), 404);
    });

    await t.test("déclaration : délai de 48 h pour le parent seulement (RG6), chevauchement (RG8), données invalides", async () => {
      const tomorrow = { childId: nina, reason: "UNJUSTIFIED", startDate: inDays(1), endDate: inDays(1), comment: "Grands-parents" };
      expectStatus(await request(base, "/absences", "POST", { ...tomorrow, childId: leo }, parentCookie), 400);
      expectStatus(await request(base, "/absences", "POST", tomorrow, staffCookie), 201);
      // Même jour que l'absence que l'équipe vient de créer pour Nina : conflit.
      expectStatus(await request(base, "/absences", "POST",
        { childId: nina, reason: "ILLNESS", startDate: inDays(1), endDate: inDays(2) }, staffCookie), 409);
      expectStatus(await request(base, "/absences", "POST",
        { childId: leo, reason: "ILLNESS", startDate: "2026-02-30", endDate: "2026-02-30" }, parentCookie), 400);
      expectStatus(await request(base, "/absences", "POST",
        { childId: leo, reason: "HOLIDAYS", startDate: inDays(3), endDate: inDays(3) }, parentCookie), 400);
    });

    await t.test("accès simultanés : deux déclarations identiques en même temps, une seule réussit (RG8)", async () => {
      const body = { childId: leo, reason: "APPOINTMENT", startDate: inDays(20), endDate: inDays(21) };
      const results = await Promise.all([
        request(base, "/absences", "POST", body, parentCookie),
        request(base, "/absences", "POST", body, staffCookie)
      ]);
      assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
    });

    await t.test("modification : date de fin par le parent (RG10), justificatif par l'équipe seulement (RG11)", async () => {
      const future = expectStatus(await request<Absence>(base, "/absences", "POST",
        { childId: leo, reason: "APPOINTMENT", startDate: inDays(5), endDate: inDays(6) }, parentCookie), 201);
      const longer = expectStatus(await request<Absence>(base, `/absences/${future.absenceId}`, "PATCH",
        { endDate: inDays(7) }, parentCookie), 200);
      assert.equal(longer.endDate, inDays(7));

      // L'absence maladie d'aujourd'hui est en cours : le justificatif peut être noté.
      const [current] = expectStatus(await request<Absence[]>(base, "/absences/today", "GET", undefined, staffCookie), 200)
        .filter((item) => item.childId === leo);
      assert.ok(current);
      expectStatus(await request(base, `/absences/${current.absenceId}`, "PATCH", { documentReceived: true }, parentCookie), 403);
      const received = expectStatus(await request<Absence>(base, `/absences/${current.absenceId}`, "PATCH",
        { documentReceived: true }, staffCookie), 200);
      assert.ok(received.documentReceivedAt);
    });

    await t.test("annulation : possible avant le début, refusée une fois commencée (RG9)", async () => {
      const future = expectStatus(await request<Absence>(base, "/absences", "POST",
        { childId: leo, reason: "ILLNESS", startDate: inDays(10), endDate: inDays(10) }, parentCookie), 201);
      expectStatus(await request(base, `/absences/${future.absenceId}`, "DELETE", undefined, parentCookie), 204);
      expectStatus(await request(base, `/absences/${future.absenceId}`, "DELETE", undefined, parentCookie), 404);
      const [started] = expectStatus(await request<Absence[]>(base, "/absences/today", "GET", undefined, staffCookie), 200)
        .filter((item) => item.childId === leo);
      assert.ok(started);
      expectStatus(await request(base, `/absences/${started.absenceId}`, "DELETE", undefined, parentCookie), 400);
    });

    await t.test("droits : l'équipe d'une autre crèche ne voit ni ne déclare rien pour nos enfants (RG2)", async () => {
      const [absence] = expectStatus(await request<Absence[]>(base, `/absences?childId=${leo}`, "GET", undefined, staffCookie), 200);
      assert.ok(absence);
      expectStatus(await request(base, `/absences?childId=${leo}`, "GET", undefined, outsiderCookie), 404);
      expectStatus(await request(base, `/absences/${absence.absenceId}`, "GET", undefined, outsiderCookie), 404);
      expectStatus(await request(base, "/absences", "POST",
        { childId: leo, reason: "ILLNESS", startDate: inDays(30), endDate: inDays(30) }, outsiderCookie), 404);
      const absents = expectStatus(await request<Absence[]>(base, "/absences/today", "GET", undefined, outsiderCookie), 200);
      assert.equal(absents.some((item) => item.childId === leo), false);
    });

    await t.test("références : les trois motifs d'absence sont renvoyés", async () => {
      const references = expectStatus(await request<{ absenceReasons: Array<{ label: string; requiresDocument: boolean }> }>(
        base, "/references", "GET", undefined, parentCookie), 200);
      assert.deepEqual(references.absenceReasons.map((reason) => reason.label), ["ILLNESS", "APPOINTMENT", "UNJUSTIFIED"]);
      assert.equal(references.absenceReasons.find((reason) => reason.label === "UNJUSTIFIED")?.requiresDocument, false);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.end();
  }
});
