# Déploiement en production — Carelia

Ce document décrit comment installer Carelia en production, la mettre à jour, sauvegarder ses données
et revenir en arrière en cas de problème. Toutes les commandes ont été jouées le 06/12/2026 sur un poste
macOS avec Docker Desktop.

Pour l'installation de **développement** (rechargement à chaud, comptes de démonstration), voir le README.

## 1. Architecture de production

```text
Navigateur ──HTTP :8080──▶ frontend (nginx)
                             ├─ fichiers du front compilés (React)
                             ├─ /api/daycares, /diaper-changes, /moods, /naps ─▶ 4 services dédiés
                             └─ /api/* et /socket.io ─────────────────────────▶ service users
                                                                                   │
                                                          tous les services ──▶ db (MySQL 8.4, volume)
```

| Choix | Raison |
| --- | --- |
| Images « production » des Dockerfiles (étapes `build` puis `production`) | Code TypeScript compilé ; dépendances de développement absentes ; API lancée avec un utilisateur non root |
| Front servi par **nginx** | Node n'est plus nécessaire pour le front : image légère. nginx relaie aussi `/api` : le navigateur ne voit qu'une origine |
| **Un seul port ouvert** (front) | Les API et MySQL ne sont joignables que sur le réseau interne de Docker |
| Mots de passe dans `.env.prod`, **sans valeur par défaut** | Compose refuse de démarrer s'il en manque un ; le fichier n'est jamais commité (`.gitignore`) |
| `restart: unless-stopped` | Les conteneurs redémarrent seuls après une panne ou un redémarrage de la machine |
| Volume MySQL dédié (`carelia_prod_mysql_data`) | Les données survivent à la reconstruction des conteneurs et ne se mélangent pas au développement |

Fichiers : [`compose.prod.yaml`](../compose.prod.yaml), [`frontend/nginx.conf`](../frontend/nginx.conf),
[`.env.prod.example`](../.env.prod.example), Dockerfiles de `backend/` et `frontend/`.

## 2. Première installation

Prérequis : Docker et Docker Compose, Git.

```sh
git clone https://github.com/celinetibouche/carelia-RNCP.git carelia && cd carelia

# 1. Configuration : copier le modèle puis remplacer chaque « a-changer »
cp .env.prod.example .env.prod
openssl rand -base64 24        # à lancer une fois par mot de passe

# 2. Construction des images et démarrage
docker compose -f compose.prod.yaml --env-file .env.prod up -d --build
docker compose -f compose.prod.yaml --env-file .env.prod ps    # « users » doit être (healthy)
```

Au premier démarrage, MySQL crée la base (`database/01_schema.sql`, `02_seed.sql`), puis le service
`users` applique les migrations (`backend/migrations/`, enregistrées dans la table `schema_migrations`).

**Premier compte administrateur** : le jeu de données initial contient un compte `admin@carelia.test`
sans mot de passe utilisable. On lui en donne un (12 caractères minimum), puis on se connecte sur
`http://localhost:8080` ; l'administrateur crée ensuite les comptes de l'équipe et des parents.

```sh
docker compose -f compose.prod.yaml --env-file .env.prod exec -e CARELIA_ADMIN_PASSWORD='…' users node dist/bootstrap-admin.js
```

Les comptes de démonstration (`bootstrap:demo`) sont refusés en production par le script lui-même.

## 3. Vérifications après installation

| Vérification | Commande ou action | Résultat obtenu le 06/12 |
| --- | --- | --- |
| Conteneurs démarrés | `… ps` | 7 conteneurs « Up », `users` (healthy) |
| Démarrage refusé sans configuration | `docker compose -f compose.prod.yaml config` sans `.env.prod` | « required variable PUBLIC_URL is missing » |
| Connexion | page de connexion, compte administrateur | 200, cookie `HttpOnly; SameSite=Strict; Secure` |
| Routage nginx vers chaque service | `/api/children`, `/api/absences/today`, `/api/daycares`, `/api/naps`, `/socket.io` | 200 |
| Rechargement d'une page de l'appli | `http://localhost:8080/absences/3` | 200 (nginx renvoie `index.html`) |
| Base non exposée | `nc -z localhost 3306` | fermé |

## 4. Mise à jour

```sh
# 1. Toujours sauvegarder avant (section 5) : les migrations ne s'annulent pas.
# 2. Récupérer la nouvelle version et reconstruire
git pull
docker compose -f compose.prod.yaml --env-file .env.prod up -d --build
```

Seuls les conteneurs dont l'image a changé sont recréés. Au démarrage, `users` applique les nouvelles
migrations ; les données du volume sont conservées.

## 5. Sauvegarde et restauration

```sh
# Sauvegarde (cohérente, sans bloquer l'application)
docker compose -f compose.prod.yaml --env-file .env.prod exec -T db \
  sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines "$MYSQL_DATABASE"' \
  > sauvegarde-$(date +%F).sql

# Restauration
docker compose -f compose.prod.yaml --env-file .env.prod exec -T db \
  sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < sauvegarde-AAAA-MM-JJ.sql
```

Testé le 06/12 : sauvegarde de 28 tables, suppression volontaire d'un motif d'absence, restauration,
le motif est revenu. Les mots de passe sont lus dans le conteneur : ils n'apparaissent pas dans la
commande. Les sauvegardes contiennent des données personnelles d'enfants : à stocker chiffrées, hors
du serveur.

## 6. Retour arrière

Si une nouvelle version pose problème :

```sh
git log --oneline                     # repérer le dernier commit qui fonctionnait
git checkout <commit>
docker compose -f compose.prod.yaml --env-file .env.prod up -d --build
```

Si la version fautive contenait une migration, restaurer aussi la sauvegarde faite juste avant la mise
à jour (section 5), car l'ancien code ne connaît pas le nouveau schéma.

## 7. Arrêt

```sh
docker compose -f compose.prod.yaml --env-file .env.prod down       # arrête, garde les données
docker compose -f compose.prod.yaml --env-file .env.prod down -v    # ⚠ supprime aussi la base
```

## 8. Limites et suite pour une vraie mise en ligne

- **HTTPS obligatoire sur un serveur réel** : en production, le cookie de session est `Secure`, donc envoyé
  uniquement en HTTPS (les navigateurs font une exception pour `localhost`). Il faudrait un certificat
  (Let's Encrypt) sur nginx ou devant lui.
- Sauvegardes à automatiser (tâche planifiée quotidienne) et à copier hors de la machine.
- Pas de supervision ni de journaux centralisés : `docker compose … logs` pour l'instant.
- Le projet n'est pas hébergé : le déploiement se fait sur un poste ou un serveur avec Docker.
