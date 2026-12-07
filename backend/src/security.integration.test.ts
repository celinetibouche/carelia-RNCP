// Tests de sécurité : tentatives d'injection SQL et de script (XSS) contre la vraie API et le vrai
// MySQL (base isolée de compose.integration.yaml). Ils prouvent que les saisies malveillantes sont
// traitées comme du simple texte : les requêtes sont paramétrées (« ? »), jamais construites en
// collant la saisie de l'utilisateur dans le SQL.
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

type Result<T> = { status: number; body: T; cookie: string | null; contentType: string | null };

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
    cookie: response.headers.get("set-cookie")?.split(";")[0] ?? null,
    contentType: response.headers.get("content-type")
  };
}

// Vérifie le code HTTP ; en cas d'échec, le corps de la réponse s'affiche pour comprendre pourquoi.
function expectStatus<T>(result: Result<T>, status: number): T {
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}

test("Sécurité : injections SQL et scripts refusés ou stockés comme du texte", async (t) => {
  await migrate();
  const suffix = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const password = "Test-Password-123!";
  const hash = await bcrypt.hash(password, 10);
  const [daycare] = await database.execute<ResultSetHeader>("INSERT INTO daycares (name) VALUES (?)", [`Sécurité ${suffix}`]);
  const [roleRows] = await database.query<(RowDataPacket & { roleId: number; label: string })[]>("SELECT role_id AS roleId, label FROM roles");
  const roleId = (label: string) => roleRows.find((row) => row.label === label)!.roleId;

  async function user(roleName: string, name: string) {
    const email = `${name}-${suffix}@carelia.test`;
    const [result] = await database.execute<ResultSetHeader>(
      `INSERT INTO users (daycare_id, role_id, email, password_hash, last_name, first_name)
       VALUES (?, ?, ?, ?, 'Test', ?)`, [daycare.insertId, roleId(roleName), email, hash, name]
    );
    return { id: result.insertId, email };
  }
  async function childOf(firstName: string, parentId: number) {
    const [result] = await database.execute<ResultSetHeader>(
      "INSERT INTO children (daycare_id, first_name, last_name, birth_date) VALUES (?, ?, 'Test', '2024-05-01')",
      [daycare.insertId, firstName]
    );
    await database.execute("INSERT INTO parent_child_links (child_id, parent_id, relationship) VALUES (?, ?, 'PARENT')", [result.insertId, parentId]);
    return result.insertId;
  }

  const staff = await user("EJE", "eje");
  const parent = await user("PARENT", "parent");
  const otherParent = await user("PARENT", "autre");
  const leo = await childOf("Léo", parent.id);
  const nina = await childOf("Nina", otherParent.id);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const login = async (email: string) => (await request(base, "/auth/login", "POST", { email, password })).cookie!;

  try {
    const staffCookie = await login(staff.email);
    const parentCookie = await login(parent.email);

    await t.test("injection SQL à la connexion : aucune session ouverte", async () => {
      // Classiques : rendre la condition toujours vraie, ou couper la vérification du mot de passe.
      for (const email of ["' OR 1=1 -- ", `${staff.email}' -- `, "' OR '1'='1"]) {
        const result = await request(base, "/auth/login", "POST", { email, password: "nimporte" });
        expectStatus(result, 401);
        assert.equal(result.cookie, null);
      }
      expectStatus(await request(base, "/auth/login", "POST", { email: staff.email, password: "' OR '1'='1" }), 401);
    });

    await t.test("injection SQL dans la recherche de la messagerie : aucun résultat en trop", async () => {
      // L'équipe a deux conversations ; une recherche injectée les renverrait toutes.
      expectStatus(await request(base, "/conversations", "POST", { childId: leo, parentId: parent.id }, staffCookie), 201);
      expectStatus(await request(base, "/conversations", "POST", { childId: nina, parentId: otherParent.id }, staffCookie), 201);
      const all = expectStatus(await request<{ total: number }>(base, "/conversations", "GET", undefined, staffCookie), 200);
      assert.equal(all.total, 2);
      const injected = encodeURIComponent("%' OR '1'='1");
      const found = expectStatus(await request<{ total: number }>(base, `/conversations?search=${injected}`, "GET", undefined, staffCookie), 200);
      assert.equal(found.total, 0);
      // Le parent ne voit que sa conversation, même en tentant d'élargir la recherche.
      const own = expectStatus(await request<{ total: number }>(base, `/conversations?search=${encodeURIComponent("' OR 1=1 -- ")}`, "GET", undefined, parentCookie), 200);
      assert.equal(own.total, 0);
    });

    await t.test("injection dans un identifiant : refusée avant d'atteindre la base", async () => {
      expectStatus(await request(base, `/absences?childId=${encodeURIComponent("1 OR 1=1")}`, "GET", undefined, staffCookie), 400);
      expectStatus(await request(base, "/absences/1%20OR%201=1", "GET", undefined, staffCookie), 400);
      expectStatus(await request(base, "/absences", "POST",
        { childId: "1 OR 1=1", reason: "ILLNESS", startDate: todayInParis(), endDate: todayInParis() }, parentCookie), 400);
    });

    await t.test("script et SQL dans un commentaire : enregistrés tels quels, comme du texte", async () => {
      const comment = "<script>alert(1)</script> '); DROP TABLE absences; --";
      const startDate = addDays(todayInParis(), 3);
      const created = expectStatus(await request<{ absenceId: number; comment: string }>(base, "/absences", "POST",
        { childId: leo, reason: "ILLNESS", startDate, endDate: startDate, comment }, parentCookie), 201);
      // Relu à l'identique : rien n'a été exécuté ni modifié. L'affichage est sûr car React échappe le texte.
      const detail = await request<{ comment: string }>(base, `/absences/${created.absenceId}`, "GET", undefined, parentCookie);
      assert.equal(expectStatus(detail, 200).comment, comment);
      // L'API répond en JSON : un navigateur n'interprète pas la réponse comme une page HTML.
      assert.match(detail.contentType ?? "", /^application\/json/);
      // La table existe toujours et contient l'absence.
      const [rows] = await database.execute<(RowDataPacket & { total: number })[]>(
        "SELECT COUNT(*) AS total FROM absences WHERE absence_id = ?", [created.absenceId]
      );
      assert.equal(rows[0]?.total, 1);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.end();
  }
});
