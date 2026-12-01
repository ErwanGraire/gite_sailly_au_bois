// POST /.netlify/functions/notifier-client   (admin uniquement)
// Corps : { reservationId, type: "confirmation" | "refus" }
//
// Envoie au client l'e-mail de validation ou d'annulation (modèle EmailJS template_8ng5jpb).
// Tout le contenu (destinataire, dates, motif, montant remboursé) est relu dans Firestore :
// le navigateur ne choisit ni l'adresse ni le texte, ce qui empêche tout envoi détourné.

const {
  firebase, reponse, ErreurClient, exigerAdmin, lireCorpsJSON, gerer,
  envoyerEmail, urlSite, recapitulatifSejour, euros
} = require('../lib/commun');

const EMAIL_VALIDE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function contenuConfirmation(res) {
  return {
    sujet: 'Confirmation de votre séjour — Une étape à Sailly-Au-Bois 🌿',
    message_intro: `Votre demande pour le logement "${res.logement}" du ${res.dateArrivee} au ${res.dateDepart} est validée ! ` +
      'Arrivée à partir de 17h00, départ avant 10h00, au 2 rue Saint-Jean, 62111 Sailly-au-Bois. ' +
      'Les clés vous seront remises par le propriétaire à votre arrivée. Stationnement gratuit dans la cour.',
    action_button_text: 'Consulter mon espace client',
    action_link: `${urlSite()}/mon-compte.html`,
    message_outro: 'Pour toute question ou demande particulière avant votre arrivée, n’hésitez pas à nous contacter.'
  };
}

function contenuRefus(res) {
  const p = res.paiement || {};
  const mentionRemboursement = p.statut === 'rembourse' && Number.isInteger(p.montantRembourseCentimes) && p.montantRembourseCentimes > 0
    ? `\n\nVotre acompte de ${euros(p.montantRembourseCentimes)} vous est intégralement remboursé sur la carte utilisée pour le paiement (délai habituel : 5 à 10 jours ouvrés).`
    : '';
  return {
    sujet: 'Information concernant votre réservation — Une étape à Sailly-Au-Bois',
    message_intro: `Nous ne pouvons malheureusement pas donner une suite favorable à votre demande de réservation pour "${res.logement}" ` +
      `aux dates du ${res.dateArrivee} au ${res.dateDepart}.\n\nMotif communiqué par l’hôte : « ${res.motifAnnulation} »${mentionRemboursement}`,
    action_button_text: 'Choisir d’autres dates',
    action_link: `${urlSite()}/index.html#reserver`,
    message_outro: 'Nous restons à votre entière disposition pour tout autre séjour ou renseignement.'
  };
}

exports.handler = gerer(async event => {
  await exigerAdmin(event);
  const corps = lireCorpsJSON(event);
  const reservationId = typeof corps.reservationId === 'string' ? corps.reservationId : '';
  const type = corps.type;
  if (!/^[A-Za-z0-9]{10,40}$/.test(reservationId)) throw new ErreurClient(400, 'Réservation invalide.');
  if (type !== 'confirmation' && type !== 'refus') throw new ErreurClient(400, 'Type d’e-mail invalide.');

  const { db } = firebase();
  const reservationRef = db.collection('reservations').doc(reservationId);
  const snap = await reservationRef.get();
  if (!snap.exists) throw new ErreurClient(404, 'Réservation introuvable.');
  const res = { logement: 'Domaine complet', ...snap.data() };

  if (res.source === 'manuel') throw new ErreurClient(409, 'Aucun e-mail pour un blocage manuel.');
  if (typeof res.email !== 'string' || !EMAIL_VALIDE.test(res.email)) throw new ErreurClient(409, 'Adresse e-mail du client invalide.');
  if (type === 'confirmation' && res.statut !== 'confirmee') throw new ErreurClient(409, 'Ce séjour n’est pas validé.');
  if (type === 'refus' && (res.statut !== 'annulee' || typeof res.motifAnnulation !== 'string' || !res.motifAnnulation)) {
    throw new ErreurClient(409, 'Ce séjour n’est pas annulé.');
  }

  // Un seul envoi par type : un double clic ou un nouvel appel ne renvoie pas l'e-mail
  const champEnvoi = `emailsEnvoyes.${type}`;
  if (res.emailsEnvoyes && res.emailsEnvoyes[type]) return reponse(200, { dejaEnvoye: true, email: res.email });

  const contenu = type === 'confirmation' ? contenuConfirmation(res) : contenuRefus(res);
  await envoyerEmail('template_8ng5jpb', {
    email_destinataire: res.email,
    to_name: res.nom || 'Client',
    // En cas d'annulation, on n'affiche pas « acompte réglé / solde à régler »
    details_complementaires: recapitulatifSejour(type === 'refus' ? { ...res, paiement: {} } : res),
    ...contenu
  });
  await reservationRef.update({ [champEnvoi]: new Date().toISOString() });

  return reponse(200, { email: res.email });
});
