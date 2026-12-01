// POST /.netlify/functions/creer-paiement
// Crée la demande de réservation (statut "attente-paiement"), bloque les dates,
// puis ouvre une page de paiement Stripe pour l'acompte de 30 %.
// Le prix est TOUJOURS recalculé ici depuis tarifs.js : le navigateur n'envoie aucun montant.

const {
  firebase, stripe, reponse, ErreurClient, utilisateurDepuisRequete, lireCorpsJSON,
  dateISOValide, aujourdhuiParis, nombreDeNuits, logementsEnConflit, sejoursSeChevauchent,
  urlSite, quotaSuivant, gerer
} = require('../lib/commun');
const { LOGEMENTS_RESERVABLES, calculerPrixReservation, calculerAcompte, TAUX_ACOMPTE } = require('../../tarifs.js');

const DUREE_MAX_NUITS = 30;
// Anti-blocage du calendrier : au plus 5 demandes de paiement par compte et par heure
const QUOTA_DEMANDES_MAX = 5;
const QUOTA_FENETRE_MS = 60 * 60 * 1000;
const DELAI_PAIEMENT_MS = 31 * 60 * 1000;     // Stripe impose 30 min minimum
const MARGE_EXPIRATION_MS = 5 * 60 * 1000;    // sécurité avant de libérer un créneau non payé

function texte(valeur, max) {
  return typeof valeur === 'string' ? valeur.trim().slice(0, max) : '';
}

function validerDemande(corps) {
  const logement = corps.logement;
  const { dateArrivee, dateDepart } = corps;
  const nbPersonnes = Number(corps.nbPersonnes);
  const optionServiettes = corps.optionServiettes === true;
  const nom = texte(corps.nom, 100);
  const message = texte(corps.message, 2000);

  if (!LOGEMENTS_RESERVABLES.includes(logement)) throw new ErreurClient(400, 'Hébergement inconnu.');
  if (!dateISOValide(dateArrivee) || !dateISOValide(dateDepart)) throw new ErreurClient(400, 'Dates invalides.');
  if (dateArrivee < aujourdhuiParis()) throw new ErreurClient(400, 'La date d’arrivée est déjà passée.');
  const nuits = nombreDeNuits(dateArrivee, dateDepart);
  if (nuits < 1 || nuits > DUREE_MAX_NUITS) {
    throw new ErreurClient(400, `La durée du séjour doit être comprise entre 1 et ${DUREE_MAX_NUITS} nuits.`);
  }
  if (nom.length < 2 || !/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(nom)) throw new ErreurClient(400, 'Nom invalide.');
  if (/[<>]/.test(message)) throw new ErreurClient(400, 'Le message ne doit pas contenir de balisage HTML.');

  const prix = calculerPrixReservation(logement, nuits, nbPersonnes, optionServiettes);
  if (!prix) {
    throw new ErreurClient(400, 'Durée minimale ou nombre de personnes non autorisé pour cet hébergement.');
  }
  return { logement, dateArrivee, dateDepart, nuits, nom, message, prix };
}

// Expire les anciennes pages de paiement non réglées de ce client (nouvel essai, retour arrière…)
async function libererPaiementsEnCoursDuClient(db, uid) {
  const snap = await db.collection('reservations').where('uid', '==', uid).get();
  for (const docRes of snap.docs) {
    const res = docRes.data();
    if (res.statut !== 'attente-paiement') continue;
    const sessionId = res.paiement && res.paiement.checkoutSessionId;
    if (sessionId) {
      try {
        await stripe().checkout.sessions.expire(sessionId);
      } catch (error) {
        // Session déjà payée ou expirée : on ne touche à rien, le webhook s'en charge
        console.warn('Expiration de session impossible', sessionId, error.message);
        continue;
      }
    }
    const batch = db.batch();
    batch.delete(docRes.ref);
    batch.delete(db.collection('disponibilites').doc(docRes.id));
    await batch.commit();
  }
}

exports.handler = gerer(async event => {
  const utilisateur = await utilisateurDepuisRequete(event);
  if (!utilisateur.email) throw new ErreurClient(400, 'Votre compte n’a pas d’adresse e-mail.');
  // Sans vérification, n'importe qui pourrait réserver (et lire les réservations) au nom d'une autre adresse
  if (utilisateur.email_verified !== true) {
    throw new ErreurClient(403, 'Confirmez votre adresse e-mail (lien reçu par e-mail) avant de réserver.');
  }
  const demande = validerDemande(lireCorpsJSON(event));
  const { db } = firebase();

  await libererPaiementsEnCoursDuClient(db, utilisateur.uid);

  const profilSnap = await db.collection('users').doc(utilisateur.uid).get();
  const profil = profilSnap.exists ? profilSnap.data() : {};
  const telephone = typeof profil.telephone === 'string' ? profil.telephone.slice(0, 25) : '';

  const { totalCentimes, acompteCentimes, soldeCentimes } = calculerAcompte(demande.prix.prixTotal);
  const maintenant = Date.now();
  const expireLe = maintenant + DELAI_PAIEMENT_MS;
  const reservationRef = db.collection('reservations').doc();
  const creneauRef = db.collection('disponibilites').doc(reservationRef.id);

  const reservation = {
    uid: utilisateur.uid,
    nom: demande.nom,
    email: utilisateur.email,
    telephone,
    logement: demande.logement,
    dateArrivee: demande.dateArrivee,
    dateDepart: demande.dateDepart,
    nbPersonnes: demande.prix.nbPersonnes,
    nombreNuits: demande.nuits,
    optionServiettes: demande.prix.optionServiettes,
    prixServiettes: demande.prix.prixServiettes,
    prixTotal: demande.prix.prixTotal,
    statut: 'attente-paiement',
    message: demande.message,
    dateCreation: new Date(maintenant).toISOString(),
    paiement: {
      statut: 'en-cours',
      tauxAcompte: TAUX_ACOMPTE,
      montantTotalCentimes: totalCentimes,
      montantAcompteCentimes: acompteCentimes,
      montantSoldeCentimes: soldeCentimes,
      expireLe
    }
  };

  // Vérification des disponibilités + blocage des dates en une seule transaction :
  // deux clients ne peuvent pas obtenir les mêmes dates.
  // Toutes les lectures (tx.get) précèdent les écritures, comme l'exige Firestore.
  const quotaRef = db.collection('quotas').doc(utilisateur.uid);
  await db.runTransaction(async tx => {
    const quotaSnap = await tx.get(quotaRef);
    const quota = quotaSuivant(quotaSnap.exists ? quotaSnap.data() : null, maintenant, QUOTA_DEMANDES_MAX, QUOTA_FENETRE_MS);
    const creneaux = await tx.get(db.collection('disponibilites'));
    const conflits = creneaux.docs.filter(c => {
      const d = c.data();
      return d.statut !== 'annulee' &&
        typeof d.logement === 'string' &&
        logementsEnConflit(demande.logement, d.logement) &&
        sejoursSeChevauchent(demande.dateArrivee, demande.dateDepart, d.dateArrivee, d.dateDepart);
    });

    // Un créneau "attente-paiement" dont la page de paiement a expiré ne bloque plus
    const aLiberer = [];
    for (const c of conflits) {
      if (c.data().statut !== 'attente-paiement') throw new ErreurClient(409, 'Ces dates viennent d’être réservées. Choisissez d’autres dates.');
      const resSnap = await tx.get(db.collection('reservations').doc(c.id));
      const exp = resSnap.exists && resSnap.data().paiement && resSnap.data().paiement.expireLe;
      if (!resSnap.exists || (Number.isFinite(exp) && exp + MARGE_EXPIRATION_MS < maintenant)) {
        aLiberer.push(c.id);
      } else {
        throw new ErreurClient(409, 'Ces dates sont en cours de réservation par un autre client. Réessayez dans 30 minutes ou choisissez d’autres dates.');
      }
    }

    aLiberer.forEach(id => {
      tx.delete(db.collection('reservations').doc(id));
      tx.delete(db.collection('disponibilites').doc(id));
    });
    tx.set(quotaRef, quota);
    tx.set(reservationRef, reservation);
    tx.set(creneauRef, {
      logement: reservation.logement,
      dateArrivee: reservation.dateArrivee,
      dateDepart: reservation.dateDepart,
      statut: reservation.statut
    });
  });

  let session;
  try {
    const base = urlSite();
    session = await stripe().checkout.sessions.create({
      mode: 'payment',
      locale: 'fr',
      customer_email: utilisateur.email,
      client_reference_id: reservationRef.id,
      expires_at: Math.floor(expireLe / 1000),
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'eur',
          unit_amount: acompteCentimes,
          product_data: {
            name: `Acompte 30 % — ${demande.logement}`,
            description: `Du ${demande.dateArrivee} au ${demande.dateDepart} · ${demande.prix.nbPersonnes} pers. · ` +
              `séjour ${(totalCentimes / 100).toLocaleString('fr-FR')} €, solde sur place`
          }
        }
      }],
      metadata: { reservationId: reservationRef.id },
      payment_intent_data: { metadata: { reservationId: reservationRef.id } },
      success_url: `${base}/mon-compte.html?paiement=ok`,
      cancel_url: `${base}/index.html?paiement=annule#reserver`
    }, { idempotencyKey: `checkout-${reservationRef.id}` });
  } catch (error) {
    // Pas de page de paiement : on libère immédiatement les dates
    console.error('Création de session Stripe impossible', error);
    const batch = db.batch();
    batch.delete(reservationRef);
    batch.delete(creneauRef);
    await batch.commit();
    throw new ErreurClient(502, 'Le paiement est momentanément indisponible. Réessayez dans quelques instants.');
  }

  await reservationRef.update({ 'paiement.checkoutSessionId': session.id });
  return reponse(200, { url: session.url });
});

// Exposé pour les tests
exports._validerDemande = validerDemande;
