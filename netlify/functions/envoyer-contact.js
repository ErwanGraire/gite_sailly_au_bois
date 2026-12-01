// POST /.netlify/functions/envoyer-contact   (public : formulaire contact.html)
// Corps : { nom, email, telephone?, sujet, message, site_web }   ("site_web" = champ piège)
//
// Envoie le message au propriétaire via le modèle EmailJS template_dy98wud. Le destinataire
// est celui configuré dans le modèle EmailJS (adresse fixe du propriétaire) : l'appelant ne
// peut pas le choisir. Limité à 5 messages par heure et par adresse IP.

const crypto = require('crypto');
const { firebase, reponse, ErreurClient, lireCorpsJSON, gerer, envoyerEmail, quotaSuivant } = require('../lib/commun');

const SUJETS = ['Question générale', 'Privatisation Domaine', 'Événement de groupe', 'Autre demande'];
const EMAIL_VALIDE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const TELEPHONE_VALIDE = /^\+?[0-9][0-9\s().-]{5,22}$/;
const NOM_VALIDE = /^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u;
const MAX_PAR_HEURE = 5;

function texte(valeur, max) {
  if (typeof valeur !== 'string') return '';
  const t = valeur.trim();
  if (t.length > max) throw new ErreurClient(400, 'Un des champs est trop long.');
  return t;
}

exports.handler = gerer(async event => {
  const corps = lireCorpsJSON(event);

  // Champ invisible pour un humain : un robot le remplit. On répond « envoyé » sans rien faire.
  if (typeof corps.site_web === 'string' && corps.site_web.trim() !== '') return reponse(200, { ok: true });

  const nom = texte(corps.nom, 100);
  const email = texte(corps.email, 254);
  const telephone = texte(corps.telephone, 25);
  const sujet = corps.sujet;
  const message = texte(corps.message, 2000);

  if (nom.length < 2 || !NOM_VALIDE.test(nom)) throw new ErreurClient(400, 'Nom invalide.');
  if (!EMAIL_VALIDE.test(email)) throw new ErreurClient(400, 'Adresse e-mail invalide.');
  if (telephone && !TELEPHONE_VALIDE.test(telephone)) throw new ErreurClient(400, 'Téléphone invalide.');
  if (!SUJETS.includes(sujet)) throw new ErreurClient(400, 'Objet invalide.');
  if (message.length < 2) throw new ErreurClient(400, 'Message vide.');
  if (/[<>]/.test(message)) throw new ErreurClient(400, 'Le message ne doit pas contenir de balisage HTML.');

  // Quota par IP, stockée hachée (aucune adresse IP en clair dans la base)
  const ip = event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'] || 'inconnue';
  const cle = crypto.createHash('sha256').update(`contact:${ip}`).digest('hex').slice(0, 40);
  const { db } = firebase();
  const quotaRef = db.collection('quotas').doc(`contact-${cle}`);
  await db.runTransaction(async tx => {
    const snap = await tx.get(quotaRef);
    tx.set(quotaRef, quotaSuivant(snap.exists ? snap.data() : null, Date.now(), MAX_PAR_HEURE, 3600 * 1000));
  });

  await envoyerEmail('template_dy98wud', {
    type_notification: `Contact - ${sujet}`,
    nom_contact: nom,
    email_contact: email,
    tel_contact: telephone || 'Non renseigné',
    contenu_details: message
  });
  return reponse(200, { ok: true });
});
