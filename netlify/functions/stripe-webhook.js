// POST /.netlify/functions/stripe-webhook  (appelé par Stripe, jamais par le navigateur)
// Événements à activer dans Stripe : checkout.session.completed, checkout.session.expired
//
// - Paiement réussi  : "attente-paiement" -> "en-attente" (validation par le propriétaire)
//                      + e-mails récapitulatif client et alerte propriétaire
// - Page expirée     : la demande non payée est supprimée et les dates libérées
// - Paiement reçu pour une demande qui n'existe plus : remboursement automatique

const { firebase, stripe, reponse, recapitulatifSejour, envoyerEmail, urlSite } = require('../lib/commun');

function evenementVerifie(event) {
  const signature = event.headers['stripe-signature'] || event.headers['Stripe-Signature'];
  const corpsBrut = Buffer.from(event.body || '', event.isBase64Encoded ? 'base64' : 'utf8');
  return stripe().webhooks.constructEvent(corpsBrut, signature, process.env.STRIPE_WEBHOOK_SECRET);
}

async function rembourserPaiementOrphelin(paymentIntentId, reservationId) {
  await stripe().refunds.create(
    { payment_intent: paymentIntentId, metadata: { reservationId, raison: 'demande-introuvable' } },
    { idempotencyKey: `remboursement-orphelin-${paymentIntentId}` }
  );
  console.warn('Paiement remboursé : demande introuvable ou déjà close', reservationId);
}

async function paiementReussi(session) {
  if (session.payment_status !== 'paid') return;
  const reservationId = session.metadata && session.metadata.reservationId;
  const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent && session.payment_intent.id;
  if (!reservationId || !paymentIntentId) return;

  const { db } = firebase();
  const reservationRef = db.collection('reservations').doc(reservationId);
  const creneauRef = db.collection('disponibilites').doc(reservationId);

  const resultat = await db.runTransaction(async tx => {
    const snap = await tx.get(reservationRef);
    if (!snap.exists) return { action: 'rembourser' };
    const res = snap.data();
    if (res.paiement && res.paiement.statut === 'paye') return { action: 'deja-traite' };
    if (res.statut !== 'attente-paiement') return { action: 'rembourser' };

    const paiement = {
      ...res.paiement,
      statut: 'paye',
      paymentIntentId,
      checkoutSessionId: session.id,
      montantPayeCentimes: session.amount_total,
      payeLe: new Date().toISOString()
    };
    delete paiement.expireLe;
    tx.update(reservationRef, { statut: 'en-attente', paiement });
    tx.set(creneauRef, {
      logement: res.logement,
      dateArrivee: res.dateArrivee,
      dateDepart: res.dateDepart,
      statut: 'en-attente'
    });
    return { action: 'notifier', reservation: { ...res, statut: 'en-attente', paiement } };
  });

  if (resultat.action === 'rembourser') {
    await rembourserPaiementOrphelin(paymentIntentId, reservationId);
    return;
  }
  if (resultat.action !== 'notifier') return;

  // Les e-mails ne bloquent jamais la réservation : une erreur est seulement journalisée
  const res = resultat.reservation;
  const recap = recapitulatifSejour(res);
  const envois = [
    envoyerEmail('template_dy98wud', {
      type_notification: 'Nouvelle demande de réservation (acompte payé)',
      nom_contact: res.nom,
      email_contact: res.email,
      tel_contact: res.telephone || 'Non renseigné',
      contenu_details: `${recap}${res.message ? `\nRemarque : ${res.message}` : ''}\n\nÀ valider ou refuser : ${urlSite()}/admin.html`
    }),
    envoyerEmail('template_8ng5jpb', {
      email_destinataire: res.email,
      sujet: 'Demande de réservation reçue — Une étape à Sailly-Au-Bois',
      to_name: res.nom,
      message_intro: `Nous avons bien reçu votre demande pour "${res.logement}" ainsi que votre acompte. ` +
        'La réservation sera définitive dès sa validation par le propriétaire. En cas de refus, l’acompte vous sera intégralement remboursé.',
      details_complementaires: recap,
      action_button_text: 'Consulter mon espace client',
      action_link: `${urlSite()}/mon-compte.html`,
      message_outro: 'Vous recevrez un e-mail dès que le propriétaire aura étudié votre demande.'
    })
  ];
  const resultats = await Promise.allSettled(envois);
  resultats.filter(r => r.status === 'rejected').forEach(r => console.error('E-mail non envoyé :', r.reason));
}

async function paiementExpire(session) {
  const reservationId = session.metadata && session.metadata.reservationId;
  if (!reservationId) return;
  const { db } = firebase();
  const reservationRef = db.collection('reservations').doc(reservationId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(reservationRef);
    if (!snap.exists || snap.data().statut !== 'attente-paiement') return;
    tx.delete(reservationRef);
    tx.delete(db.collection('disponibilites').doc(reservationId));
  });
}

exports.handler = async event => {
  if (event.httpMethod !== 'POST') return reponse(405, { erreur: 'Méthode non autorisée.' });

  let evenement;
  try {
    evenement = evenementVerifie(event);
  } catch (error) {
    console.warn('Signature Stripe invalide', error.message);
    return reponse(400, { erreur: 'Signature invalide.' });
  }

  try {
    if (evenement.type === 'checkout.session.completed') await paiementReussi(evenement.data.object);
    else if (evenement.type === 'checkout.session.expired') await paiementExpire(evenement.data.object);
  } catch (error) {
    // Code 500 : Stripe renverra l'événement plus tard (traitement idempotent)
    console.error('Traitement du webhook impossible', evenement.type, error);
    return reponse(500, { erreur: 'Traitement impossible.' });
  }
  return reponse(200, { recu: true });
};
