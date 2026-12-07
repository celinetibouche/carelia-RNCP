# Plan de tests — Carelia

Ce document explique **comment** l'application est testée et **quelles règles** chaque test vérifie.
La vérification fonctionnelle, du point de vue de l'utilisateur, est dans le [cahier de recette](recette.md).

Il porte surtout sur la fonctionnalité **F3 Absences** (règles RG1 à RG11 de [besoins.md](besoins.md)).
F1 (bulletin quotidien) et F2 (messagerie) étaient déjà couvertes par des tests au moment de l'import du projet.

## 1. Stratégie : trois niveaux de tests automatisés

| Niveau | Ce qui est testé | Outil | Où |
| --- | --- | --- | --- |
| **Unitaire back-end** | Les règles métier seules, sans base ni HTTP. Une règle est une fonction pure : on lui donne la date du jour et les données, elle accepte ou refuse. | `node:test` | `backend/src/unit.test.ts` |
| **Intégration back-end** | L'API complète : vraie application Express, vraie base MySQL, vraies sessions. On vérifie les codes HTTP, les droits par rôle et l'enregistrement en base. | `node:test` + `fetch` + MySQL 8.4 dans Docker | `backend/src/*.integration.test.ts` |
| **Unitaire front-end** | Les fonctions sans affichage : formats de date, droits affichés, navigation, synchronisation de la messagerie. | `node:test` (Node 24) | `frontend/tests/` |

Puis une **recette manuelle** dans le navigateur (cahier de recette).

Tous les tests automatisés sont relancés par l'**intégration continue** (GitHub Actions,
`.github/workflows/ci.yml`) à chaque push sur `main`, avec un audit des failles connues des dépendances.

### Pourquoi ce découpage

- Les règles des absences dépendent de la date du jour. En les écrivant comme des fonctions qui
  **reçoivent la date du jour en paramètre** (`absences.rules.ts`), on les teste à une date fixe : le
  résultat est le même quel que soit le jour où on lance les tests.
- Les droits (RG1, RG2) et le chevauchement (RG8) dépendent de la base : ils ne peuvent être prouvés
  qu'avec un vrai MySQL, d'où les tests d'intégration.
- Les tests d'intégration créent **leurs propres données** (crèche, comptes, enfants) avec un suffixe unique :
  ils ne dépendent pas des données de démonstration et peuvent être relancés sans nettoyage.

### Base de test isolée

Les tests back-end tournent dans `compose.integration.yaml` : une base MySQL **en mémoire** (`tmpfs`),
recréée à chaque lancement. Un garde-fou (`backend/scripts/test-guard.mjs`) refuse de lancer les tests
si l'adresse de la base n'est pas celle de ce conteneur : impossible d'écrire par erreur dans la base de
développement.

## 2. Lancer les tests

```sh
# Back-end : unitaires + intégration (base isolée), puis nettoyage
docker compose -p carelia-integration-tests -f compose.integration.yaml up --build --abort-on-container-exit --exit-code-from integration-tests
docker compose -p carelia-integration-tests -f compose.integration.yaml down --remove-orphans

# Front-end (Node >= 22.6), dans le conteneur du front qui contient les dépendances
docker compose exec frontend npm test
```

## 3. Traçabilité : chaque règle et ses tests

U = test unitaire back (`unit.test.ts`), I = test d'intégration (`absences.integration.test.ts`),
F = test unitaire front (`frontend/tests/absences.test.ts`), R = cas de recette.

| Règle | Énoncé court | Tests automatisés | Recette |
| --- | --- | --- | --- |
| RG1 | Un parent n'agit que sur ses enfants | I « droits » : liste et déclaration pour un autre enfant → 404 | R10 |
| RG2 | L'équipe n'agit que sur sa crèche | I « droits » : un membre d'une autre crèche → 404 | R11 |
| RG3 | Pas de date de début passée | U « contrôles d'une déclaration » | R3 |
| RG4 | Fin ≥ début | U « contrôles d'une déclaration », U « modification de la date de fin » ; contrainte `CHECK` en base (migration 008) | — |
| RG5 | Maladie / rendez-vous le jour même | U « contrôles d'une déclaration » ; I « déclaration : maladie le jour même » | R1 |
| RG6 | Injustifiée : 48 h avant pour un parent, pas pour l'équipe | U « contrôles d'une déclaration » ; I « délai de 48 h » (parent 400, équipe 201) | R4, R5 |
| RG7 | Injustifiée : commentaire obligatoire | U « contrôles d'une déclaration » | R4 |
| RG8 | Pas de chevauchement | U « pas de chevauchement » ; I « chevauchement » (409) ; **I « accès simultanés »** | R6 |
| RG9 | Annulation avant le début seulement | U « annulation » ; I « annulation » (204 puis 400) ; F | R8, R9 |
| RG10 | Fin modifiable si à plus de 24 h | U « modification de la date de fin » ; I « modification » ; F | R7 |
| RG11 | Justificatif : équipe seulement, pendant l'absence et 7 jours après | U « justificatif » ; I « modification » (parent 403, équipe 200) ; F | R12, R13 |
| US5 | Absents du jour, équipe seulement | I « déclaration » (présent dans `/today`) ; I « droits » (parent 403) | R2, R14 |
| Sécurité | Injections SQL et scripts (XSS) sans effet | I « sécurité » (`security.integration.test.ts`) : connexion avec `' OR 1=1 --` → 401 ; recherche de la messagerie injectée → aucun résultat en trop ; identifiant `1 OR 1=1` → 400 ; commentaire `<script>…</script> '); DROP TABLE absences; --` → enregistré et relu à l'identique, table intacte | — |

### Les tests de sécurité (injections)

Toutes les requêtes SQL sont **paramétrées** : la saisie de l'utilisateur est envoyée à MySQL séparément
du texte de la requête (les `?`), elle ne peut donc jamais devenir du code SQL. Les identifiants sont
validés comme des entiers avant d'atteindre la base, et React échappe tout texte affiché (pas de
`dangerouslySetInnerHTML`). Le fichier `security.integration.test.ts` le prouve en envoyant à la vraie API
des charges d'attaque classiques et en vérifiant qu'elles sont refusées ou stockées comme du simple texte.

### Le test des accès simultanés (RG8)

Le contrôle « pas de chevauchement » lit les absences puis insère. Si deux personnes déclarent au même
moment, les deux lectures pourraient passer avant les insertions. Le back-end l'empêche avec une
**transaction qui verrouille la ligne de l'enfant** (`SELECT … FOR UPDATE`). Le test envoie deux
déclarations identiques **en même temps** (`Promise.all`) et vérifie qu'on obtient exactement une
création (201) et un refus (409).

## 4. Résultats

| Date | Back-end (unitaires + intégration) | Front-end | Remarque |
| --- | --- | --- | --- |
| 06/11/2026 | 55 / 55 | 31 / 31 | État à l'import du projet |
| 23/11/2026 | 70 / 70 | 34 / 34 | Ajout de F3 : 6 tests unitaires et 9 tests d'intégration back-end (dont RG2 et accès simultanés), 3 tests unitaires front-end |
| 07/12/2026 | 75 / 75 | 34 / 34 | Ajout des tests de sécurité (injections SQL et scripts) ; tous les tests tournent aussi dans la CI GitHub Actions à chaque push |

## 5. Limites connues

- Pas de tests de bout en bout automatisés (navigateur piloté) : les écrans sont vérifiés par la recette.
- Les copies des règles côté front servent seulement à afficher ou masquer les boutons ; la sécurité
  repose sur le back-end, qui refait tous les contrôles.
