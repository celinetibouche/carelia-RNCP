# Cahier de recette — F3 Absences

La recette vérifie, **du point de vue de l'utilisateur**, que la fonctionnalité répond aux besoins
([besoins.md](besoins.md) : user stories US1 à US8, règles RG1 à RG11). Les tests automatisés et la façon
dont chaque règle est vérifiée dans le code sont décrits dans le [plan de tests](plan-de-tests.md).

## Conditions de la recette

| | |
| --- | --- |
| Date | 23/11/2026 (« aujourd'hui » dans les cas ci-dessous) |
| Version | branche `main`, après le commit des écrans des absences |
| Environnement | application lancée en local (`docker compose up -d --build`), navigateur Chrome, largeur d'écran téléphone (390 px) |
| Comptes | parent : `parent@carelia.test` (Camille Durand, mère de Lina) ; équipe : `equipe@carelia.test` (Marie, EJE) |
| Données au départ | Lina n'a pas d'absence aujourd'hui ; elle a un rendez-vous le 4/12 et une absence injustifiée du 20 au 22/12 |
| Exécution | cas déroulés dans le navigateur par un script qui clique et lit l'écran comme un utilisateur (puppeteer) ; R1, R6 et R12 rejoués ensuite à la main le 07/12/2026 (voir « Rejeu manuel ») |

## Cas de recette

| Cas | Besoin | Profil | Étapes | Résultat attendu | Résultat obtenu | Statut |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | US1, RG5 | Parent | Accueil → « Déclarer une absence » → motif Maladie, du 23/11 au 23/11 → « Valider l'absence » | Retour à « Absences de Lina », une carte « 23 novembre 2026 · Maladie · Justificatif attendu » | Retour à la liste, carte Maladie du jour affichée | OK |
| R2 | US5 | Équipe | Ouvrir le tableau de bord | « Absents aujourd'hui » = 1 ; Lina Durand listée avec l'étiquette Maladie | Compteur à 1, Lina Durand listée | OK |
| R3 | RG3 | Parent | Ouvrir « Déclarer une absence », ouvrir le calendrier de la date de début | Aucune date avant aujourd'hui n'est sélectionnable | Date minimale proposée : 23/11/2026 | OK |
| R4 | RG6, RG7 | Parent | Dans le formulaire, choisir le motif Injustifiée | Date de début minimale : 25/11 (avant-veille) ; rappel « au moins 48 h à l'avance » ; commentaire obligatoire | Minimum 25/11, rappel affiché, commentaire obligatoire | OK |
| R5 | US6, RG6 | Équipe | Tableau de bord → « Déclarer » → Lina, Injustifiée, le 24/11, commentaire « Appel du parent ce matin » → Valider | Absence acceptée malgré le délai de moins de 48 h (l'équipe n'y est pas soumise) | Absence injustifiée du 24/11 créée, retour à la liste | OK |
| R6 | RG8 | Parent | Déclarer à nouveau une maladie le 23/11 pour Lina | Refus avec le message « Cet enfant a déjà une absence sur ces dates. » | Message affiché, rien n'est créé | OK |
| R7 | US4, RG10 | Parent | Ouvrir l'absence du 20–22/12 → « Modifier la date de fin » → 23/12 → Enregistrer | La période devient « 20–23 décembre 2026 » | Période affichée : 20–23 décembre 2026 | OK |
| R8 | US3, RG9 | Parent | Ouvrir l'absence du 4/12 → « Annuler l'absence » → confirmer | Une confirmation est demandée ; retour à la liste, l'absence du 4/12 n'y est plus | Confirmation demandée, absence supprimée | OK |
| R9 | RG9 | Parent | Ouvrir l'absence du jour (déjà commencée) | Pas de bouton « Annuler l'absence » | Bouton absent | OK |
| R10 | RG1 | Parent | Saisir l'adresse des absences d'un enfant qui n'est pas le sien (`/enfants/999/absences`) | Message « Enfant introuvable. », aucune donnée affichée | « Enfant introuvable. » | OK |
| R11 | RG2 | Équipe d'une autre crèche | Consulter ou déclarer une absence pour Lina | Refus (« introuvable »), Lina absente de ses absents du jour | Non jouable avec les données de démonstration (une seule crèche) ; **vérifié par le test d'intégration** « l'équipe d'une autre crèche… (RG2) » | OK (test auto) |
| R12 | US7, RG11 | Équipe | Ouvrir l'absence du jour de Lina → activer « Justificatif reçu » | L'interrupteur passe à « activé », la ligne Document indique « Justificatif reçu » | Interrupteur activé, « Justificatif reçu » | OK |
| R13 | RG11 | Parent | Ouvrir l'absence du jour de Lina | Pas d'interrupteur « Justificatif reçu » (réservé à l'équipe) | Interrupteur absent | OK |
| R14 | US5 | Parent | Ouvrir l'accueil | Pas de liste « Absents du jour » (réservée à l'équipe) | Bloc absent | OK |

## Bilan

- **14 cas sur 14 conformes** (13 joués dans le navigateur, 1 vérifié par un test automatisé).
- Aucune anomalie bloquante.
- Écart volontaire avec la maquette : une absence **injustifiée** n'affiche pas « Justificatif attendu »,
  car elle n'en demande pas (RG11). La maquette P9 l'affichait par erreur.

## Rejeu manuel du 07/12/2026

Trois cas rejoués à la main dans Chrome, sur une base de démonstration recréée le jour même (Lina sans
absence ce jour-là, un rendez-vous le 17/12). Captures d'écran conservées pour le dossier.

| Cas | Profil | Ce qui a été fait | Résultat obtenu | Statut |
| --- | --- | --- | --- | --- |
| R1 | Équipe | Tableau de bord → « Déclarer » → Lina, Maladie, 07/12 → « Valider l'absence » | Retour à « Absences de Lina », carte « 7 décembre 2026 · Maladie · Justificatif attendu », déclarée par Marie Laurent | OK |
| R6 | Parent | « Déclarer une absence » → Maladie, 07/12 → « Valider l'absence » | Message « Cet enfant a déjà une absence sur ces dates. », rien n'est créé | OK |
| R12 | Équipe | Accueil → absence du 07/12 de Lina → interrupteur « Justificatif reçu » | Interrupteur activé, ligne Document « Justificatif reçu » | OK |

## Points non couverts par cette recette

- Accès simultanés (deux déclarations au même moment) : vérifié par le test d'intégration dédié, pas
  reproductible à la main de façon fiable.
- Passage de minuit à Paris (« aujourd'hui » calculé à l'heure de Paris) : vérifié par un test unitaire.
