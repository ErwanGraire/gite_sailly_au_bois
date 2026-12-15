// Contenu de TOUS les e-mails EmailJS envoyés par les fonctions Netlify (serveur uniquement).
// Ce module ne fait que construire des paramètres de modèle : l'envoi est fait par
// envoyerEmail() (commun.js), avec la clé privée EMAILJS_PRIVATE_KEY.
//
// Modèles EmailJS — noms de variables à NE PAS changer sans mettre à jour le tableau de bord :
//   CLIENT        template_8ng5jpb : email_destinataire, sujet, to_name, message_intro,
//                                    details_complementaires, action_button_text, action_link, message_outro
//   PROPRIÉTAIRE  template_dy98wud : type_notification, nom_contact, email_contact, tel_contact, contenu_details
//
// Les textes utilisent des retours à la ligne "\n" : dans le modèle EmailJS, les blocs
// concernés doivent être affichés avec `white-space: pre-line` (voir README).

const { euros, urlSite } = require('./commun');
const { DELAI_ANNULATION_DOMAINE_JOURS } = require('../../tarifs.js');

const TEMPLATE_CLIENT = 'template_8ng5jpb';
const TEMPLATE_PROPRIETAIRE = 'template_dy98wud';

const GITE = {
  nom: 'Une étape à Sailly-au-Bois',
  hote: 'Eric Klisz',
  adresse: '2 rue Saint-Jean, 62111 Sailly-au-Bois',
  telephone: '06 81 73 80 43',
  email: 'gitesailly@gmail.com'
};

const SIGNATURE = [
  'Au plaisir de vous accueillir,',
  `${GITE.hote} — ${GITE.nom}`,
  GITE.adresse,
  `${GITE.telephone} · ${GITE.email}`
].join('\n');

const CONSIGNES_ARRIVEE = [
  '• Arrivée à partir de 17h00, départ avant 10h00',
  `• Adresse : ${GITE.adresse}`,
  '• Les clés vous sont remises en main propre par le propriétaire',
  '• Paiement : l’acompte de 30 % a été réglé en ligne lors de la réservation ; le solde restant est à régler sur place à votre arrivée, en espèces ou par chèque',
  '• Stationnement gratuit dans la cour',
  "• Les chiens sont autorisés uniquement à condition que leurs propriétaires s'en occupent bien et veillent au respect des lieux et de la tranquillité du domaine."
].join('\n');

// --- Mise en forme ---------------------------------------------------------

function dateValide(valeur) {
  return typeof valeur === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valeur) &&
    !Number.isNaN(new Date(`${valeur}T00:00:00Z`).getTime());
}

// "2026-12-20" -> "dimanche 20 décembre 2026" (date calendaire, sans décalage de fuseau)
function dateLongue(valeur) {
  if (!dateValide(valeur)) return 'date à confirmer';
  return new Intl.DateTimeFormat('fr-FR', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
  }).format(new Date(`${valeur}T00:00:00Z`));
}

function decalerJours(valeur, jours) {
  const d = new Date(`${valeur}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + jours);
  return d.toISOString().slice(0, 10);
}

function texteOuVide(valeur) {
  return typeof valeur === 'string' ? valeur.trim() : '';
}

function logement(res) {
  return texteOuVide(res.logement) || 'Domaine complet';
}

function estDomaine(res) {
  return logement(res).includes('Domaine complet');
}

function nomClient(res) {
  return texteOuVide(res.nom) || 'Madame, Monsieur';
}

// Récapitulatif du séjour en liste à puces. Une ligne sans donnée est omise (jamais "undefined").
// avecPaiement = false : on n'affiche pas « acompte réglé / solde à régler » (séjour annulé).
function recapitulatifSejour(res, { avecPaiement = true } = {}) {
  const p = (avecPaiement && res.paiement) || {};
  const nuits = Number.isInteger(res.nombreNuits) && res.nombreNuits > 0
    ? `${res.nombreNuits} nuit${res.nombreNuits > 1 ? 's' : ''}` : '';
  const lignes = [
    `• Hébergement : ${logement(res)}`,
    `• Arrivée : ${dateLongue(res.dateArrivee)} (à partir de 17h00)`,
    `• Départ : ${dateLongue(res.dateDepart)} (avant 10h00)`,
    nuits ? `• Durée : ${nuits}` : '',
    Number.isInteger(res.nbPersonnes) ? `• Voyageurs : ${res.nbPersonnes} personne${res.nbPersonnes > 1 ? 's' : ''}` : '',
    '• Linge de lit : inclus',
    typeof res.optionServiettes === 'boolean'
      ? `• Serviettes : ${res.optionServiettes ? `oui${Number.isFinite(res.prixServiettes) ? ` (+${res.prixServiettes} €)` : ''}` : 'non'}`
      : '',
    Number.isFinite(res.prixTotal) ? `• Montant total du séjour : ${euros(Math.round(res.prixTotal * 100))}` : '',
    Number.isInteger(p.montantAcompteCentimes) && p.statut === 'paye'
      ? `• Acompte réglé en ligne (30 %) : ${euros(p.montantAcompteCentimes)}` : '',
    Number.isInteger(p.montantSoldeCentimes) && p.statut === 'paye'
      ? `• Solde à régler sur place à l’arrivée (espèces ou chèque) : ${euros(p.montantSoldeCentimes)}` : ''
  ];
  return lignes.filter(Boolean).join('\n');
}

function paragraphes(...blocs) {
  return blocs.map(texteOuVide).filter(Boolean).join('\n\n');
}

function emailClient(res, { sujet, intro, recap, bouton, lien, conclusion }) {
  return {
    email_destinataire: res.email,
    sujet: `${sujet} — ${GITE.nom}`,
    to_name: nomClient(res),
    message_intro: intro,
    details_complementaires: recap,
    action_button_text: bouton,
    action_link: lien,
    message_outro: paragraphes(conclusion, SIGNATURE)
  };
}

function emailProprietaire(res, { titre, details }) {
  return {
    type_notification: titre,
    nom_contact: texteOuVide(res.nom) || 'Non renseigné',
    email_contact: texteOuVide(res.email) || 'Non renseigné',
    tel_contact: texteOuVide(res.telephone) || 'Non renseigné',
    contenu_details: details
  };
}

const lienEspaceClient = () => `${urlSite()}/mon-compte.html`;
const lienReserver = () => `${urlSite()}/index.html#reserver`;
const lienAdmin = () => `${urlSite()}/admin.html`;

// --- E-mails client (template_8ng5jpb) ------------------------------------

// Après paiement de l'acompte (stripe-webhook)
function demandeRecue(res) {
  return emailClient(res, {
    sujet: 'Nous avons bien reçu votre demande de réservation',
    intro: paragraphes(
      `Merci pour votre demande de réservation pour ${logement(res)} et pour le règlement de votre acompte.`,
      'Votre demande est maintenant entre les mains du propriétaire. La réservation deviendra définitive dès sa validation, qui vous sera confirmée par e-mail. En cas de refus, votre acompte vous sera intégralement remboursé.'
    ),
    recap: recapitulatifSejour(res),
    bouton: 'Suivre ma demande',
    lien: lienEspaceClient(),
    conclusion: 'Vous pouvez suivre l’avancement de votre demande à tout moment depuis votre espace client.'
  });
}

// Validation par le propriétaire (notifier-client, type "confirmation")
function sejourConfirme(res) {
  return emailClient(res, {
    sujet: 'Votre séjour est confirmé',
    intro: paragraphes(
      `Bonne nouvelle : votre séjour à ${logement(res)} du ${dateLongue(res.dateArrivee)} au ${dateLongue(res.dateDepart)} est confirmé !`,
      'Nous nous réjouissons de vous accueillir. Voici le récapitulatif de votre réservation et les informations utiles pour votre arrivée.'
    ),
    recap: paragraphes(recapitulatifSejour(res), `Votre arrivée :\n${CONSIGNES_ARRIVEE}`),
    bouton: 'Consulter mon espace client',
    lien: lienEspaceClient(),
    conclusion: 'Pour toute question ou demande particulière avant votre arrivée (heure d’arrivée tardive, lit bébé…), n’hésitez pas à nous contacter.'
  });
}

function mentionAcompte(res) {
  const p = res.paiement || {};
  if (p.statut === 'rembourse' && Number.isInteger(p.montantRembourseCentimes) && p.montantRembourseCentimes > 0) {
    return `Votre acompte de ${euros(p.montantRembourseCentimes)} vous est intégralement remboursé sur la carte utilisée lors du paiement. Selon votre banque, il apparaîtra sur votre compte sous 5 à 10 jours ouvrés.`;
  }
  if (p.statut === 'conserve') {
    return 'Conformément à l’article 7 de nos conditions générales de vente, l’acompte versé reste acquis.';
  }
  return '';
}

function ligneMotif(res) {
  const motif = texteOuVide(res.motifAnnulation);
  return motif ? `Motif : ${motif}` : '';
}

// Clôture d'un dossier par le propriétaire (notifier-client, type "refus"). Trois situations :
//  - le client avait demandé l'annulation (demandeAnnulation) ;
//  - un séjour déjà confirmé est annulé par le propriétaire ;
//  - une demande est refusée avant validation.
function sejourAnnuleOuRefuse(res) {
  const sejour = `${logement(res)} du ${dateLongue(res.dateArrivee)} au ${dateLongue(res.dateDepart)}`;
  const commun = { recap: recapitulatifSejour(res, { avecPaiement: false }), lien: lienReserver() };

  if (res.demandeAnnulation) {
    return emailClient(res, {
      ...commun,
      sujet: 'Confirmation de l’annulation de votre séjour',
      intro: paragraphes(
        `Comme vous nous l’avez demandé, votre séjour à ${sejour} est annulé.`,
        mentionAcompte(res)
      ),
      bouton: 'Réserver un autre séjour',
      conclusion: 'Nous espérons avoir le plaisir de vous accueillir une prochaine fois.'
    });
  }
  if (res.emailsEnvoyes && res.emailsEnvoyes.confirmation) {
    return emailClient(res, {
      ...commun,
      sujet: 'Annulation de votre séjour',
      intro: paragraphes(
        `Nous sommes au regret de vous informer que nous devons annuler votre séjour à ${sejour}.`,
        ligneMotif(res),
        mentionAcompte(res),
        'Nous vous présentons toutes nos excuses pour ce désagrément.'
      ),
      bouton: 'Choisir d’autres dates',
      conclusion: 'Nous serions heureux de vous accueillir à d’autres dates : n’hésitez pas à consulter nos disponibilités ou à nous contacter.'
    });
  }
  return emailClient(res, {
    ...commun,
    sujet: 'Votre demande de réservation',
    intro: paragraphes(
      'Nous vous remercions sincèrement de l’intérêt que vous portez à notre gîte.',
      `Nous ne sommes malheureusement pas en mesure de donner une suite favorable à votre demande pour ${sejour}.`,
      ligneMotif(res),
      mentionAcompte(res)
    ),
    bouton: 'Choisir d’autres dates',
    conclusion: 'D’autres dates vous conviendraient peut-être : nos disponibilités sont consultables à tout moment sur notre site.'
  });
}

// Accusé de réception d'une demande d'annulation (demander-annulation)
function demandeAnnulationRecue(res) {
  const regle = estDomaine(res) && dateValide(res.dateArrivee)
    ? `Pour le Domaine complet, l’annulation avec remboursement de l’acompte est possible jusqu’à ${DELAI_ANNULATION_DOMAINE_JOURS} jours avant l’arrivée, soit jusqu’au ${dateLongue(decalerJours(res.dateArrivee, -DELAI_ANNULATION_DOMAINE_JOURS))} inclus : votre demande a bien été reçue dans ce délai.`
    : 'Les modalités de remboursement de l’acompte sont celles prévues à l’article 7 de nos conditions générales de vente.';
  return emailClient(res, {
    sujet: 'Votre demande d’annulation a bien été reçue',
    intro: paragraphes(
      `Nous avons bien reçu votre demande d’annulation pour votre séjour à ${logement(res)} du ${dateLongue(res.dateArrivee)} au ${dateLongue(res.dateDepart)}.`,
      'Le propriétaire va la traiter dans les meilleurs délais et vous confirmera l’annulation par e-mail.',
      regle
    ),
    recap: recapitulatifSejour(res),
    bouton: 'Suivre ma demande',
    lien: lienEspaceClient(),
    conclusion: 'Pour toute précision, vous pouvez nous joindre par téléphone ou par e-mail.'
  });
}

// --- E-mails propriétaire (template_dy98wud) ------------------------------

function nouvelleDemande(res) {
  return emailProprietaire(res, {
    titre: 'Nouvelle demande de réservation (acompte payé)',
    details: paragraphes(
      recapitulatifSejour(res),
      texteOuVide(res.message) ? `Message du client :\n${texteOuVide(res.message)}` : '',
      `À valider ou refuser : ${lienAdmin()}`
    )
  });
}

function alerteDemandeAnnulation(res) {
  return emailProprietaire(res, {
    titre: 'Demande d’annulation d’un client',
    details: paragraphes(
      recapitulatifSejour(res),
      'Le client a demandé l’annulation depuis son espace. Traitez-la avec « Annuler séjour » (remboursement ou non de l’acompte).',
      `À traiter : ${lienAdmin()}`
    )
  });
}

function messageContact({ nom, email, telephone, sujet, message }) {
  return emailProprietaire({ nom, email, telephone }, {
    titre: `Message du formulaire de contact — ${sujet}`,
    details: message
  });
}

module.exports = {
  TEMPLATE_CLIENT,
  TEMPLATE_PROPRIETAIRE,
  recapitulatifSejour,
  dateLongue,
  client: { demandeRecue, sejourConfirme, sejourAnnuleOuRefuse, demandeAnnulationRecue },
  proprietaire: { nouvelleDemande, alerteDemandeAnnulation, messageContact }
};
