# Gîte de Sailly-au-Bois — « Une étape à Sailly-Au-Bois »

Site vitrine et de réservation du gîte situé 2 rue Saint-Jean, 62111 Sailly-au-Bois (Hauts-de-France).
Site **100 % statique** (HTML / CSS / JavaScript, sans étape de build), hébergé sur **Netlify**,
avec **Firebase** (Authentication + Cloud Firestore) pour les comptes et les réservations, et **EmailJS**
pour les notifications par e-mail.

## Architecture

```
Navigateur ──► Netlify (fichiers statiques)
   │
   ├──► Firebase Authentication   comptes clients et compte propriétaire
   ├──► Cloud Firestore           users / reservations / disponibilites
   └──► EmailJS                   e-mails de notification et de confirmation
```

La sécurité des données ne repose pas sur le code du navigateur : elle est garantie par les
**règles Firestore** ([firestore.rules](firestore.rules)), appliquées par les serveurs de Firebase.

## Structure du projet

```
gite_sailly_au_bois/
├── index.html            Accueil + calendrier et formulaire de réservation
├── gite.html             Présentation des espaces et des 5 hébergements, grilles tarifaires
├── decouvrir.html        Découverte de la région
├── contact.html          Coordonnées, horaires, formulaire de contact (EmailJS)
├── auth.html             Connexion / inscription / mot de passe oublié
├── reset-password.html   Définition d'un nouveau mot de passe (lien Firebase)
├── mon-compte.html       Espace client : profil, séjours, annulation
├── admin.html            Tableau de bord propriétaire (accès réservé au rôle admin)
├── confidentialite.html  Politique de confidentialité et cookies
│
├── firebase-config.js    Initialisation Firebase, exporte `auth` et `db`
├── auth-utils.js         Session Firebase, barre de navigation, menu burger mobile, validations
├── auth.js               Logique de auth.html (module)
├── calendrier.js         Grille tarifaire (source unique), calcul des prix, calendrier
├── script.js             Réservation côté client (module, page index.html)
├── mon-compte.js         Espace client
├── admin.js              Tableau de bord propriétaire (module)
├── cookies.js            Bandeau cookies
│
├── style.css, mon-compte.css
├── firestore.rules       Règles de sécurité Firestore (à publier dans la console Firebase)
└── photo_gite/           Photos (hébergements, parties communes, découverte)
```

## Données Firestore

| Collection | Contenu | Accès |
|---|---|---|
| `users/{uid}` | `nom`, `prenom`, `nomComplet`, `email`, `telephone`, `photo`, `role` (`client` ou `admin`), `createdAt` | L'utilisateur lit et modifie son profil, sans pouvoir changer `role`. L'admin lit tout. |
| `reservations/{id}` | Demande complète : `uid`, `nom`, `email`, `telephone`, `logement`, `dateArrivee`, `dateDepart`, `nbPersonnes`, `nombreNuits`, `optionServiettes`, `prixServiettes`, `prixTotal`, `statut`, `message`, `dateCreation`, et éventuellement `motifAnnulation` ou `source: "manuel"` | **Privée**. Le client crée sa demande (`en-attente`), la lit et peut l'annuler. L'admin valide, refuse, modifie, supprime et bloque des dates. |
| `disponibilites/{id}` | Copie **publique et sans donnée personnelle** : `logement`, `dateArrivee`, `dateDepart`, `statut`. Même identifiant que la réservation. | Lecture publique (calendrier). Écriture en même temps que la réservation correspondante. |

Valeurs de `statut` : `en-attente`, `confirmee`, `annulee`.
Les dates sont au format `AAAA-MM-JJ`. Une réservation occupe les nuits de l'arrivée (incluse) au
départ (exclu) : un départ avant 10h et une arrivée à partir de 17h le même jour sont compatibles.

Chaque écriture touchant une réservation met à jour les deux collections dans un même `writeBatch`.
À chaque connexion, le tableau de bord admin resynchronise `disponibilites` avec `reservations`.

## Tarifs

Tous les prix sont définis une seule fois dans `TARIFS_LOGEMENTS` ([calendrier.js](calendrier.js)).
Ce tableau sert à l'affichage des grilles (gite.html), à l'estimation et à l'enregistrement de la
réservation, à l'espace client, au tableau de bord et aux e-mails.

- **La Bergerie, L'Écurie** (1–2 pers.), **L'Étable** (1–3), **Le Grenier** (1–4), **Le Pigeonnier** (2–5) :
  prix total dégressif de 1 à 7 nuits selon le nombre de personnes.
- **Domaine complet** (10–15 pers.) : forfait de 2 à 7 nuits.
- Au-delà de 7 nuits : prix 7 nuits + (prix 7 nuits − prix 6 nuits) par nuit supplémentaire.
- Linge de lit inclus. Serviettes de toilette en option : **+5 € par personne**.

## Notifications EmailJS

Service `service_p3hgn5k`. Clé publique initialisée dans chaque page qui envoie des e-mails.

| Template | Destinataire | Variables |
|---|---|---|
| `template_dy98wud` | Propriétaire (adresse fixée dans le template) : nouvelle demande, message de contact, annulation client | `type_notification`, `nom_contact`, `email_contact`, `tel_contact`, `contenu_details` |
| `template_8ng5jpb` | Client (`{{email_destinataire}}`) : accusé de réception, confirmation, refus | `email_destinataire`, `sujet`, `to_name`, `message_intro`, `details_complementaires`, `action_button_text`, `action_link`, `message_outro` |

## Informations pratiques affichées

- Contact : `gitesailly@gmail.com` — 06 81 73 80 43
- Arrivée à partir de 17h, départ avant 10h, remise des clés en main propre par le propriétaire

## Lancer le site en local

Les modules ES et Firebase nécessitent un serveur HTTP (pas d'ouverture directe du fichier) :

```bash
python -m http.server 8000
```

Puis ouvrir `http://localhost:8000`. Ajoutez `localhost` aux domaines autorisés de Firebase Auth et d'EmailJS.

## Déploiement Netlify

1. Publier le contenu de [firestore.rules](firestore.rules) dans la console Firebase
   (Firestore Database > Règles > Publier).
2. Déployer le dossier tel quel sur Netlify : aucune commande de build, dossier de publication `.` (racine).
3. Ajouter le domaine Netlify (et le domaine personnalisé) :
   - dans Firebase > Authentication > Paramètres > Domaines autorisés ;
   - dans EmailJS > Account > Security (domaines autorisés) ;
   - dans Google Cloud > Identifiants : restriction « référents HTTP » de la clé API Firebase.
4. Se connecter une fois à `admin.html` pour synchroniser `disponibilites` avec les réservations existantes.

## Compte administrateur

Il n'existe aucun identifiant dans le code. Pour donner l'accès propriétaire :

1. Créer le compte (inscription sur le site ou Firebase > Authentication).
2. Dans Firestore, document `users/{uid}` de ce compte, définir `role` = `"admin"` (à la main dans la console).

`admin.html` vérifie la session Firebase et ce rôle ; les règles Firestore refusent toute opération
d'administration aux autres comptes. Le bouton « Quitter » appelle `signOut`.
