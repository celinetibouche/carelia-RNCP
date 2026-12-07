# Carelia

Application web de suivi quotidien pour les crèches : bulletin quotidien et messagerie entre l'équipe et les parents.

## Installation (développement)

Prérequis : **Git** et **Docker Desktop** (ou Docker Engine + Compose). Rien d'autre à installer : Node,
MySQL et les dépendances tournent dans des conteneurs.

```sh
# 1. Récupérer le projet
git clone https://github.com/celinetibouche/carelia-RNCP.git carelia && cd carelia

# 2. (Facultatif) Configuration : changer les ports s'ils sont déjà pris sur le poste
cp .env.example .env

# 3. Lancer l'application (front, 5 services d'API, MySQL) ; le premier lancement prend quelques minutes
docker compose up -d --build
docker compose ps                     # attendre que « users » soit (healthy)

# 4. Créer les comptes de démonstration, avec un mot de passe choisi (12 caractères minimum)
docker compose exec -e CARELIA_DEMO_PASSWORD='choisir-un-mot-de-passe' users npm run bootstrap:demo
```

Ouvrir **http://localhost:5173** et se connecter avec le mot de passe choisi :

| Compte | Rôle | Ce qu'on peut faire |
| --- | --- | --- |
| `equipe@carelia.test` | Équipe (EJE) | Tableau de bord, enfants, bulletins, absents du jour, messagerie |
| `parent@carelia.test` | Parent de Lina | Bulletin du jour, déclarer une absence, messagerie |
| `admin@carelia.test` | Direction | Tout ce que fait l'équipe, plus la gestion des utilisateurs |

Le mot de passe de démonstration n'est écrit nulle part dans le dépôt (qui est public) : chacun choisit
le sien à l'installation. Au démarrage, l'API applique seule les migrations de la base
(`backend/migrations/`).

**Tests** (détails dans [`docs/plan-de-tests.md`](docs/plan-de-tests.md)) :

```sh
# Back-end : tests unitaires et d'intégration, sur une base MySQL isolée en mémoire
docker compose -p carelia-integration-tests -f compose.integration.yaml up --build --abort-on-container-exit --exit-code-from integration-tests
docker compose -p carelia-integration-tests -f compose.integration.yaml down --remove-orphans
# Front-end : tests unitaires, dans le conteneur du front
docker compose exec frontend npm test
```

**Arrêter** : `docker compose down` (garde les données) ; `docker compose down -v` remet la base à zéro.

**Production** : voir [`docs/deploiement.md`](docs/deploiement.md). L'intégration continue
([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) relance tous les tests à chaque push sur `main`.

### Documentation

| Document | Contenu |
| --- | --- |
| [`docs/besoins.md`](docs/besoins.md) | Besoins, règles de gestion, user stories |
| [`docs/ecrans.md`](docs/ecrans.md), [`docs/maquettes/`](docs/maquettes/) | Écrans et maquettes |
| [`docs/mcd/`](docs/mcd/) | Modèle conceptuel et logique des données |
| [`docs/plan-de-tests.md`](docs/plan-de-tests.md), [`docs/recette.md`](docs/recette.md) | Tests et cahier de recette |
| [`docs/deploiement.md`](docs/deploiement.md) | Déploiement de production, sauvegarde, retour arrière |

## Feuille de route — titre RNCP « Concepteur développeur d'applications »

Travaux restant à réaliser sur Carelia pour le titre. Échéance : fin novembre 2026.

| # | Compétence | À réaliser | Effort | État |
| --- | --- | --- | --- | --- |
| C5 | Analyser les besoins et maquetter | Expression des besoins de **F3 Absences**, user stories, diagramme de cas d'utilisation, **maquettes Figma de toute l'application** (nouveau design) et leur enchaînement (exportés dans `docs/maquettes/`) | moyen | fait |
| C7 | Concevoir une base de données relationnelle | **MCD/MLD** mis à jour (base actuelle + F3) + migration `008_absences.sql` (table `absences`) | moyen | fait |
| C2, C3, C8 | Réaliser la fonctionnalité conçue | **F3 Absences** : un parent signale l'absence de son enfant, l'équipe voit les absents du jour, avec les règles métier et les droits par rôle | moyen | fait |
| C2 | Refonte du front | D'après les maquettes : d'abord le socle visuel (couleurs, typographies, composants communs), puis les écrans prioritaires (connexion, accueil, Absences), puis les autres si le temps le permet | moyen à gros | fait |
| C9 | Plan de tests et jeu d'essai | Plan de tests de F3, tests d'intégration de F3, **cahier de recette** (`docs/recette.md` : entrée, résultat attendu, résultat obtenu) | moyen | fait |
| C10 | Préparer et documenter le déploiement | `compose.prod.yaml` (images de production, pas de port MySQL exposé, secrets en variables), front servi par nginx, `docs/deploiement.md` (installation, migrations, sauvegarde et restauration, retour arrière) | moyen | fait |
| C11 | Mise en production DevOps | Pipeline **GitHub Actions** : lint, typecheck, `npm audit`, tests, build des images | moyen | fait |
| C1 | Environnement de travail | Le projet se lance du premier coup après un `git clone` : `.env.example` corrigé, comptes de démo en une commande (mot de passe choisi, rien de secret dans le dépôt), section « Installation » de ce README, testée sur un clone neuf | moyen | fait |

### Ordre de réalisation

1. Import du projet et premier push.
2. Expression des besoins F3, user stories et maquettes de toute l'application (C5).
3. MCD/MLD et migration F3 (C7).
4. F3 Absences : back-end puis écrans (C3, C8, C2).
5. Refonte du front : socle visuel, puis écrans prioritaires (C2).
6. Plan de tests, tests F3 et cahier de recette (C9).
7. Pipeline GitHub Actions (C11).
8. Production : `compose.prod.yaml`, nginx, documentation (C10).
9. Installation sans accroc : `.env.example`, comptes de démo, section « Installation » (C1).

À noter au fil de l'eau pour le dossier : la veille sur les failles de sécurité (sites, mots-clés, failles trouvées et corrigées).
