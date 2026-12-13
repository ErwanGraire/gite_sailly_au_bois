// POST /.netlify/functions/notifier-client   (admin uniquement)
// Corps : { reservationId, type: "confirmation" | "refus" }
//
// Envoie au client l'e-mail de validation ou d'annulation (modèle EmailJS template_8ng5jpb).
// Tout le contenu (destinataire, dates, motif, montant remboursé) est relu dans Firestore :
// le navigateur ne choisit ni l'adresse ni le texte, ce qui empêche tout envoi détourné.

const {
  firebase, reponse, ErreurClient, exigerAdmin, lireCorpsJSON, gerer, envoyerEmail
} = require('../lib/commun');
const emails = require('../lib/emails');

const EMAIL_VALIDE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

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
  // Le motif est facultatif : sans motif, la ligne « Motif » est simplement omise
  if (type === 'refus' && res.statut !== 'annulee') throw new ErreurClient(409, 'Ce séjour n’est pas annulé.');

  // Un seul envoi par type : un double clic ou un nouvel appel ne renvoie pas l'e-mail
  const champEnvoi = `emailsEnvoyes.${type}`;
  if (res.emailsEnvoyes && res.emailsEnvoyes[type]) return reponse(200, { dejaEnvoye: true, email: res.email });

  const parametres = type === 'confirmation'
    ? emails.client.sejourConfirme(res)
    : emails.client.sejourAnnuleOuRefuse(res);
  await envoyerEmail(emails.TEMPLATE_CLIENT, parametres);
  await reservationRef.update({ [champEnvoi]: new Date().toISOString() });

  return reponse(200, { email: res.email });
});
