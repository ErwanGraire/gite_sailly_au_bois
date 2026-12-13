// POST /.netlify/functions/demander-annulation   (client connecté, e-mail vérifié)
// Corps : { reservationId }
//
// Enregistre une DEMANDE d'annulation sur la réservation du client et prévient le propriétaire.
// Aucun remboursement automatique (CGV art. 7) : le propriétaire traite la demande depuis
// admin.html (« Refuser » / « Annuler séjour » → rembourser-reservation).
//
// Les règles de délai sont celles de tarifs.js (politiqueAnnulationClient), partagées avec
// l'affichage de mon-compte : séjour non commencé, et J-7 pour le Domaine complet.
// Le navigateur n'est jamais cru : statut, dates et propriétaire sont relus dans Firestore.
const {
  firebase, reponse, ErreurClient, utilisateurDepuisRequete, lireCorpsJSON, gerer,
  aujourdhuiParis, envoyerEmail, recapitulatifSejour, urlSite
} = require('../lib/commun');
const { politiqueAnnulationClient } = require('../../tarifs.js');

const MESSAGES_REFUS = {
  'statut': 'Cette réservation ne peut pas faire l’objet d’une demande d’annulation.',
  'deja-demandee': 'Une demande d’annulation a déjà été envoyée pour ce séjour.',
  'date-inconnue': 'Date d’arrivée inconnue : contactez directement le propriétaire.',
  'sejour-commence': 'Le séjour a commencé ou est terminé : l’annulation n’est plus possible.',
  'delai-depasse': 'Le délai d’annulation (7 jours avant l’arrivée) est dépassé pour le Domaine complet.'
};

exports.handler = gerer(async event => {
  const utilisateur = await utilisateurDepuisRequete(event);
  if (utilisateur.email_verified !== true || !utilisateur.email) {
    throw new ErreurClient(403, 'Confirmez votre adresse e-mail avant de faire cette demande.');
  }
  const { reservationId } = lireCorpsJSON(event);
  if (typeof reservationId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(reservationId)) {
    throw new ErreurClient(400, 'Réservation invalide.');
  }

  const { db } = firebase();
  const reservationRef = db.collection('reservations').doc(reservationId);
  const demandeLe = new Date().toISOString();

  // Transaction : deux clics simultanés ne créent qu'une seule demande (et un seul e-mail)
  const res = await db.runTransaction(async tx => {
    const snap = await tx.get(reservationRef);
    // Même message si la réservation n'existe pas ou appartient à un autre client
    if (!snap.exists || snap.data().email !== utilisateur.email) {
      throw new ErreurClient(404, 'Réservation introuvable.');
    }
    const donnees = snap.data();
    const politique = politiqueAnnulationClient(donnees, aujourdhuiParis());
    if (!politique.autorisee) throw new ErreurClient(409, MESSAGES_REFUS[politique.raison]);
    tx.update(reservationRef, { demandeAnnulation: { demandeLe } });
    return donnees;
  });

  // L'e-mail ne conditionne pas la demande : elle reste visible dans admin.html
  try {
    await envoyerEmail('template_dy98wud', {
      type_notification: 'Demande d’annulation d’un client',
      nom_contact: res.nom || '',
      email_contact: res.email,
      tel_contact: res.telephone || 'Non renseigné',
      contenu_details: `${recapitulatifSejour(res)}\n\nÀ traiter : ${urlSite()}/admin.html`
    });
  } catch (error) {
    console.error('E-mail de demande d’annulation non envoyé', reservationId, error);
  }

  return reponse(200, { demandeLe });
});
