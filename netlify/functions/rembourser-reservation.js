// POST /.netlify/functions/rembourser-reservation   (admin uniquement)
// Corps : { reservationId, motif, rembourser }
// rembourser = true (défaut) : rembourse l'acompte Stripe PUIS annule et libère les dates.
// rembourser = false : annulation à l'initiative du client après acceptation (CGV art. 7),
//                      l'acompte est conservé, les dates sont libérées.
// Si le remboursement échoue, rien n'est modifié dans Firestore.

const { firebase, stripe, reponse, ErreurClient, exigerAdmin, lireCorpsJSON, gerer } = require('../lib/commun');

// Réutilise un remboursement déjà créé (double clic, nouvel essai après une erreur réseau…)
async function rembourserUneSeuleFois(paymentIntentId, reservationId) {
  const existants = await stripe().refunds.list({ payment_intent: paymentIntentId, limit: 10 });
  const actif = existants.data.find(r => ['succeeded', 'pending', 'requires_action'].includes(r.status));
  if (actif) return actif;
  return stripe().refunds.create(
    { payment_intent: paymentIntentId, metadata: { reservationId, raison: 'annulation-proprietaire' } },
    { idempotencyKey: `remboursement-${reservationId}` }
  );
}

exports.handler = gerer(async event => {
  await exigerAdmin(event);
  const corps = lireCorpsJSON(event);
  const reservationId = typeof corps.reservationId === 'string' ? corps.reservationId : '';
  const motif = typeof corps.motif === 'string' ? corps.motif.trim() : '';
  const rembourser = corps.rembourser !== false;
  if (!/^[A-Za-z0-9]{10,40}$/.test(reservationId)) throw new ErreurClient(400, 'Réservation invalide.');
  if (!motif || motif.length > 500 || /[<>]/.test(motif)) throw new ErreurClient(400, 'Motif invalide (500 caractères maximum).');

  const { db } = firebase();
  const reservationRef = db.collection('reservations').doc(reservationId);
  const snap = await reservationRef.get();
  if (!snap.exists) throw new ErreurClient(404, 'Réservation introuvable.');
  const res = snap.data();
  const paiement = res.paiement || {};

  if (paiement.statut === 'rembourse') {
    return reponse(200, { dejaRembourse: true, montantRembourseCentimes: paiement.montantRembourseCentimes || 0 });
  }
  if (paiement.statut !== 'paye' || !paiement.paymentIntentId) {
    throw new ErreurClient(409, 'Cette réservation n’a pas d’acompte payé à rembourser.');
  }

  const creneauAnnule = {
    logement: res.logement,
    dateArrivee: res.dateArrivee,
    dateDepart: res.dateDepart,
    statut: 'annulee'
  };

  if (!rembourser) {
    const batch = db.batch();
    batch.update(reservationRef, {
      statut: 'annulee',
      motifAnnulation: motif,
      paiement: { ...paiement, statut: 'conserve', conserveLe: new Date().toISOString() }
    });
    batch.set(db.collection('disponibilites').doc(reservationId), creneauAnnule);
    await batch.commit();
    return reponse(200, { montantRembourseCentimes: 0, acompteConserve: true });
  }

  let remboursement;
  try {
    remboursement = await rembourserUneSeuleFois(paiement.paymentIntentId, reservationId);
  } catch (error) {
    console.error('Remboursement Stripe impossible', reservationId, error);
    throw new ErreurClient(502, `Le remboursement Stripe a échoué : ${error.message || 'erreur inconnue'}. La réservation n’a pas été modifiée.`);
  }

  const batch = db.batch();
  batch.update(reservationRef, {
    statut: 'annulee',
    motifAnnulation: motif,
    paiement: {
      ...paiement,
      statut: 'rembourse',
      refundId: remboursement.id,
      montantRembourseCentimes: remboursement.amount,
      rembourseLe: new Date().toISOString()
    }
  });
  batch.set(db.collection('disponibilites').doc(reservationId), creneauAnnule);
  await batch.commit();

  return reponse(200, { montantRembourseCentimes: remboursement.amount });
});
