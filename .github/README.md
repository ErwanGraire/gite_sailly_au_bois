# Gîte de Sailly-au-Bois — « Une étape à Sailly-Au-Bois »

Site vitrine et de réservation du gîte situé 2 rue Saint-Jean, 62111 Sailly-au-Bois (Hauts-de-France).
Site statique (HTML / CSS / JavaScript) hébergé sur **Netlify**, avec trois **Netlify Functions**
pour le paiement de l'acompte (**Stripe**), **Firebase** (Authentication + Cloud Firestore) pour les
comptes et les réservations, et **EmailJS** pour les notifications par e-mail.

## Architecture

```
Navigateur ──► Netlify (fichiers statiques)
   │
   ├──► Firebase Authentication   comptes clients et compte propriétaire
   ├──► Cloud Firestore           lecture ; écritures admin (validation, blocages manuels)
   └──► Netlify Functions ──► Stripe          page de paiement, remboursements
                          ──► Firestore (SDK Admin)   création des demandes, statut du paiement
                          ──► EmailJS (API serveur)   tous les e-mails (paiement, validation, refus, contact)
```

La sécurité ne repose pas sur le code du navigateur :
- les **règles Firestore** ([firestore.rules](../.firestore/firestore.rules)) interdisent aux clients de créer
  une réservation ou de toucher au champ `paiement` ;
- le **prix et l'acompte sont recalculés par le serveur** à partir de [tarifs.js](../tarifs.js) ;
- les clés secrètes (Stripe, compte de service Firebase, clé privée EmailJS) ne sont que dans les
  variables d'environnement Netlify.

## Paiement (Stripe)

Le client paie en ligne un **acompte de 30 %** (solde sur place). Débit immédiat ; remboursement
intégral si le propriétaire refuse. Pas d'annulation automatique par le client (voir [cgv.html](../cgv.html)) :
depuis `mon-compte.html`, il envoie une **demande d'annulation** (fonction `demander-annulation`) que le
propriétaire traite dans `admin.html`. Règle unique `politiqueAnnulationClient` dans [tarifs.js](../tarifs.js),
appliquée à l'affichage et vérifiée côté serveur (jours calendaires Europe/Paris) :
- plus de demande possible dès le jour d'arrivée (séjour en cours ou terminé) ;
- **Domaine complet** : demande possible jusqu'à J-7 inclus avant l'arrivée ;
- sans date d'arrivée valide : le client est invité à contacter le propriétaire.

| Étape | `reservations.statut` | `paiement.statut` | `disponibilites` | Qui écrit |
|---|---|---|---|---|
| Formulaire envoyé | `attente-paiement` | `en-cours` | dates bloquées | `creer-paiement` |
| Paiement abandonné (30 min) | supprimée | — | supprimé | `stripe-webhook` |
| Acompte payé | `en-attente` | `paye` | `en-attente` | `stripe-webhook` (+ 2 e-mails) |
| Validation admin | `confirmee` | `paye` | `confirmee` | admin.html |
| Refus / annulation admin | `annulee` | `rembourse` | `annulee` | `rembourser-reservation` |
| Annulation client après acceptation | `annulee` | `conserve` | `annulee` | `rembourser-reservation` (case décochée) |

Si le remboursement Stripe échoue, rien n'est modifié et l'admin voit l'erreur.
Une réservation dont l'acompte est payé ne peut être ni annulée ni supprimée depuis le navigateur.

## Structure du projet

```
gite_sailly_au_bois/
├── index.html            Accueil + calendrier et formulaire de réservation
├── gite.html             Présentation des espaces et des 5 hébergements, grilles tarifaires
├── decouvrir.html        Découverte de la région
├── contact.html          Coordonnées, horaires, formulaire de contact (fonction envoyer-contact)
├── auth.html             Connexion / inscription / mot de passe oublié
├── reset-password.html   Définition d'un nouveau mot de passe (lien Firebase)
├── mon-compte.html       Espace client : profil, séjours, statut de l'acompte
├── admin.html            Tableau de bord propriétaire (accès réservé au rôle admin)
├── confidentialite.html  Politique de confidentialité et cookies
├── cgv.html              Conditions générales de vente (acompte, annulation)
├── mentions-legales.html Mentions légales
│
├── firebase-config.js    Initialisation Firebase, exporte `auth` et `db`
├── auth-utils.js         Session Firebase, barre de navigation, menu burger mobile, validations
├── auth.js               Logique de auth.html (module)
├── tarifs.js             Grille tarifaire, calcul du prix et de l'acompte (navigateur ET serveur)
├── calendrier.js         Calendrier, grilles tarifaires HTML, lecture des infos de prix
├── script.js             Réservation côté client (module, page index.html)
├── mon-compte.js         Espace client
├── admin.js              Tableau de bord propriétaire (module)
├── cookies.js            Bandeau cookies
│
├── style.css, mon-compte.css
├── .firestore/firestore.rules   Règles de sécurité Firestore (à publier dans la console Firebase)
├── netlify.toml, package.json
├── scripts/construire-site.mjs   Construit dist/, seul dossier publié (liste blanche)
├── netlify/functions/    creer-paiement, stripe-webhook, rembourser-reservation, notifier-client, envoyer-contact, demander-annulation
├── netlify/lib/commun.js Firebase Admin, Stripe, vérification du jeton, envoi EmailJS serveur
├── netlify/lib/emails.js Contenu de tous les e-mails EmailJS (objets, textes, récapitulatif, signature)
└── photo_gite/           Photos (hébergements, parties communes, découverte)
```

## Données Firestore

| Collection | Contenu | Accès |
|---|---|---|
| `users/{uid}` | `nom`, `prenom`, `nomComplet`, `email`, `telephone`, `photo`, `role` (`client` ou `admin`), `createdAt` | L'utilisateur lit et modifie son profil, sans pouvoir changer `role`. L'admin lit tout. |
| `reservations/{id}` | Demande complète : `uid`, `nom`, `email`, `telephone`, `logement`, `dateArrivee`, `dateDepart`, `nbPersonnes`, `nombreNuits`, `optionServiettes`, `prixServiettes`, `prixTotal`, `statut`, `message`, `dateCreation`, et éventuellement `motifAnnulation`, `source: "manuel"`, `demandeAnnulation: { demandeLe }` (écrit par `demander-annulation`) ou `masqueeAdmin: true` (masquée des listes admin, conservée et visible dans l'historique du client) | **Privée**. Le client crée sa demande (`en-attente`), la lit et peut l'annuler. L'admin valide, refuse, modifie, supprime et bloque des dates. |
| `disponibilites/{id}` | Copie **publique et sans donnée personnelle** : `logement`, `dateArrivee`, `dateDepart`, `statut`. Même identifiant que la réservation. | Lecture publique (calendrier). Écriture en même temps que la réservation correspondante. |

Valeurs de `statut` : `attente-paiement`, `en-attente`, `confirmee`, `annulee`.
Les demandes client contiennent aussi `uid`, `nombreNuits`, `prixTotal` et un objet `paiement`
(`statut`, montants en centimes, identifiants Stripe), écrit uniquement par les fonctions Netlify.
Les dates sont au format `AAAA-MM-JJ`. Une réservation occupe les nuits de l'arrivée (incluse) au
départ (exclu) : un départ avant 10h et une arrivée à partir de 17h le même jour sont compatibles.

Chaque écriture touchant une réservation met à jour les deux collections dans une même opération
(transaction côté serveur, `writeBatch` côté admin).
À chaque connexion, le tableau de bord admin resynchronise `disponibilites` avec `reservations`.

## Tarifs

Tous les prix sont définis une seule fois dans `TARIFS_LOGEMENTS` ([tarifs.js](../tarifs.js)).
Ce fichier est chargé par le navigateur (grilles, estimation) **et** par les fonctions Netlify
(montant réellement encaissé). Acompte : `TAUX_ACOMPTE = 0.30`, calculé en centimes.

- **La Bergerie, L'Écurie** (1–2 pers.), **L'Étable** (1–3), **Le Grenier** (1–4), **Le Pigeonnier** (2–5) :
  prix total dégressif de 1 à 7 nuits selon le nombre de personnes.
- **Domaine complet** (10–15 pers.) : forfait de 2 à 7 nuits.
- Au-delà de 7 nuits : prix 7 nuits + (prix 7 nuits − prix 6 nuits) par nuit supplémentaire.
- Linge de lit inclus. Serviettes de toilette en option : **+5 € par personne**.

## Notifications EmailJS

Service `service_p3hgn5k`. **Tous les e-mails partent du serveur** (API REST + `EMAILJS_PRIVATE_KEY`) :
`stripe-webhook` (après paiement), `notifier-client` (validation / refus, admin uniquement, contenu relu
dans Firestore) et `envoyer-contact` (formulaire de contact : champ piège, 5 messages/heure/IP).
Dans EmailJS > Account > Security, cocher **« Use Private Key »** : la clé publique seule ne permet
plus aucun envoi depuis un navigateur.

| Template | Destinataire | Variables |
|---|---|---|
| `template_dy98wud` | Propriétaire (adresse fixée dans le template) : nouvelle demande payée, demande d'annulation, message de contact | `type_notification`, `nom_contact`, `email_contact`, `tel_contact`, `contenu_details` |
| `template_8ng5jpb` | Client (`{{email_destinataire}}`) : demande reçue, séjour confirmé, refus / annulation, accusé de demande d'annulation | `email_destinataire`, `sujet`, `to_name`, `message_intro`, `details_complementaires`, `action_button_text`, `action_link`, `message_outro` |

Tous les textes sont construits dans [netlify/lib/emails.js](../netlify/lib/emails.js) avec des retours à la ligne :
dans les deux modèles, afficher `message_intro`, `details_complementaires`, `message_outro` et `contenu_details`
dans un bloc `<div style="white-space: pre-line">…</div>`. La signature du gîte est incluse dans `message_outro`.

E-mails de compte (vérification d'adresse, mot de passe oublié) : envoyés par Firebase Auth en français
(`auth.languageCode = 'fr'`, [firebase-config.js](../firebase-config.js)) ; modèles à personnaliser dans
Authentication > Templates.

## Informations pratiques affichées

- Contact : `gitesailly@gmail.com` — 06 81 73 80 43
- Arrivée à partir de 17h, départ avant 10h, remise des clés en main propre par le propriétaire

## Lancer le site en local

Les modules ES et Firebase nécessitent un serveur HTTP (pas d'ouverture directe du fichier) :

```bash
python -m http.server 8000
```

Puis ouvrir `http://localhost:8000`. Ajoutez `localhost` aux domaines autorisés de Firebase Auth et d'EmailJS.
Le paiement nécessite les fonctions : utilisez `netlify dev` (Netlify CLI) avec un fichier `.env`
local (jamais commité) contenant les variables ci-dessous, en clés Stripe **de test**.

## Déploiement Netlify

1. Publier le contenu de [firestore.rules](../.firestore/firestore.rules) dans la console Firebase
   (Firestore Database > Règles > Publier).
2. Déployer sur Netlify : la configuration est dans [netlify.toml](../netlify.toml) (publication de `dist/`,
   construit par [scripts/construire-site.mjs](../scripts/construire-site.mjs) avec les seuls fichiers publics,
   fonctions dans `netlify/functions`, dépendances installées depuis `package.json`).
3. Variables d'environnement Netlify (Site configuration > Environment variables) :

   | Variable | Origine |
   |---|---|
   | `STRIPE_SECRET_KEY` | Stripe > Développeurs > Clés API (`sk_test_…` puis `sk_live_…`) |
   | `STRIPE_WEBHOOK_SECRET` | Stripe > Webhooks > endpoint `https://<site>/.netlify/functions/stripe-webhook`, événements `checkout.session.completed`, `checkout.session.expired` et `payment_intent.payment_failed` (journalisé seulement) |
   | `FIREBASE_SERVICE_ACCOUNT` | Firebase > Paramètres > Comptes de service > clé privée (JSON encodé en base64) |
   | `EMAILJS_PRIVATE_KEY` | EmailJS > Account > Security ; activer « Allow EmailJS API for non-browser applications » |

4. Ajouter le domaine Netlify (et le domaine personnalisé) :
   - dans Firebase > Authentication > Paramètres > Domaines autorisés ;
   - dans EmailJS > Account > Security (domaines autorisés) ;
   - dans Google Cloud > Identifiants : restriction « référents HTTP » de la clé API Firebase.
5. Se connecter une fois à `admin.html` pour synchroniser `disponibilites` avec les réservations existantes.

## Compte administrateur

Il n'existe aucun identifiant dans le code. Pour donner l'accès propriétaire :

1. Créer le compte (inscription sur le site ou Firebase > Authentication).
2. Dans Firestore, document `users/{uid}` de ce compte, définir `role` = `"admin"` (à la main dans la console).
3. Vérifier l'adresse e-mail de ce compte (« Mon compte » > « Recevoir le lien de validation ») : sans cela, l'accès est refusé.

`admin.html` et les fonctions Netlify vérifient la session Firebase, l'e-mail vérifié et ce rôle ; les règles Firestore refusent toute opération
d'administration aux autres comptes. Le bouton « Quitter » appelle `signOut`.
