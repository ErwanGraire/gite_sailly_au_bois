// Outils partagés par les fonctions Netlify (exécutées côté serveur uniquement).
// Les secrets viennent des variables d'environnement Netlify, jamais du code.

const admin = require('firebase-admin');
const Stripe = require('stripe');

// --- Firebase Admin (contourne les règles Firestore : à n'utiliser que côté serveur) ---
// FIREBASE_SERVICE_ACCOUNT : fichier JSON du compte de service, encodé en base64 (ou collé tel quel).
function compteDeService() {
  const brut = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!brut) throw new Error('Variable FIREBASE_SERVICE_ACCOUNT manquante');
  const json = brut.startsWith('{') ? brut : Buffer.from(brut, 'base64').toString('utf8');
  let compte;
  try {
    compte = JSON.parse(json);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT illisible : JSON ou JSON encodé en base64 attendu');
  }
  if (!compte.project_id || !compte.client_email || !compte.private_key) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT incomplet (project_id, client_email, private_key)');
  }
  // Clé collée sur une seule ligne : les retours à la ligne deviennent des "\n" littéraux
  compte.private_key = compte.private_key.replace(/\\n/g, '\n');
  return compte;
}

function firebase() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(compteDeService()) });
  }
  return { db: admin.firestore(), auth: admin.auth() };
}

// --- Stripe ---
let clientStripe;
function stripe() {
  if (!clientStripe) {
    if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY manquante');
    clientStripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return clientStripe;
}

// --- Réponses HTTP ---
function reponse(statusCode, corps) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(corps)
  };
}

class ErreurClient extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

// --- Authentification : jeton Firebase envoyé par le navigateur ---
async function utilisateurDepuisRequete(event) {
  const entete = event.headers.authorization || event.headers.Authorization || '';
  const jeton = entete.startsWith('Bearer ') ? entete.slice(7) : '';
  if (!jeton) throw new ErreurClient(401, 'Connexion requise.');
  // Hors du try : une erreur de configuration serveur doit donner une 500, pas « session expirée »
  const { auth } = firebase();
  try {
    return await auth.verifyIdToken(jeton);
  } catch (error) {
    console.warn('Jeton Firebase refusé', error.code || error.message);
    throw new ErreurClient(401, 'Session expirée. Reconnectez-vous.');
  }
}

async function exigerAdmin(event) {
  const utilisateur = await utilisateurDepuisRequete(event);
  const profil = await firebase().db.collection('users').doc(utilisateur.uid).get();
  if (!profil.exists || profil.data().role !== 'admin') {
    throw new ErreurClient(403, 'Accès réservé à l’administrateur.');
  }
  return utilisateur;
}

function lireCorpsJSON(event) {
  if (event.httpMethod !== 'POST') throw new ErreurClient(405, 'Méthode non autorisée.');
  try {
    const brut = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : (event.body || '');
    const corps = JSON.parse(brut);
    if (!corps || typeof corps !== 'object') throw new Error();
    return corps;
  } catch {
    throw new ErreurClient(400, 'Requête invalide.');
  }
}

// --- Dates ---
function dateISOValide(valeur) {
  if (typeof valeur !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return false;
  const d = new Date(`${valeur}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valeur;
}

function aujourdhuiParis() {
  // Format AAAA-MM-JJ dans le fuseau du gîte
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
}

function nombreDeNuits(arrivee, depart) {
  return Math.round((new Date(`${depart}T00:00:00Z`) - new Date(`${arrivee}T00:00:00Z`)) / 86400000);
}

// Même règle que le calendrier public (script.js / calendrier.js) :
// le Domaine complet bloque tout, et tout logement pris bloque le Domaine complet.
function logementsEnConflit(a, b) {
  return a.includes('Domaine complet') || b.includes('Domaine complet') || a === b;
}

// Nuits [arrivée, départ[ qui se chevauchent (le jour du départ reste libre)
function sejoursSeChevauchent(a1, d1, a2, d2) {
  return a1 < d2 && a2 < d1;
}

// --- Montants ---
function euros(centimes) {
  return `${(centimes / 100).toLocaleString('fr-FR', { minimumFractionDigits: centimes % 100 ? 2 : 0, maximumFractionDigits: 2 })} €`;
}

// --- Quotas anti-abus (collection "quotas", inaccessible aux navigateurs) ---
// Fenêtre fixe : au plus `max` appels par `fenetreMs`. Renvoie le document à réécrire,
// ou lève une 429. À appeler avec des données lues dans la même transaction.
function quotaSuivant(donnees, maintenant, max, fenetreMs) {
  const courant = donnees && Number.isFinite(donnees.debut) && maintenant - donnees.debut < fenetreMs
    ? donnees
    : { debut: maintenant, n: 0 };
  if (courant.n >= max) {
    const minutes = Math.ceil((courant.debut + fenetreMs - maintenant) / 60000);
    throw new ErreurClient(429, `Trop de tentatives. Réessayez dans ${minutes} minute${minutes > 1 ? 's' : ''}.`);
  }
  return { debut: courant.debut, n: courant.n + 1 };
}

// Tolère les anciennes réservations (champs absents) : une ligne sans donnée est omise
function recapitulatifSejour(res) {
  const p = res.paiement || {};
  const nuits = Number.isInteger(res.nombreNuits) ? ` (${res.nombreNuits} nuit${res.nombreNuits > 1 ? 's' : ''})` : '';
  return [
    `Hébergement : ${res.logement}`,
    `Dates : du ${res.dateArrivee} au ${res.dateDepart}${nuits}`,
    Number.isInteger(res.nbPersonnes) ? `Nombre de personnes : ${res.nbPersonnes}` : '',
    'Linge de lit : inclus',
    typeof res.optionServiettes === 'boolean'
      ? `Serviettes : ${res.optionServiettes ? `Oui${Number.isFinite(res.prixServiettes) ? ` (+${res.prixServiettes} €)` : ''}` : 'Non'}`
      : '',
    Number.isFinite(res.prixTotal) ? `Prix total du séjour : ${euros(Math.round(res.prixTotal * 100))}` : '',
    Number.isInteger(p.montantAcompteCentimes) ? `Acompte réglé en ligne (30 %) : ${euros(p.montantAcompteCentimes)}` : '',
    Number.isInteger(p.montantSoldeCentimes) ? `Solde à régler sur place : ${euros(p.montantSoldeCentimes)}` : '',
    'Arrivée à partir de 17h, départ avant 10h, remise des clés par le propriétaire.'
  ].filter(Boolean).join('\n');
}

// --- EmailJS côté serveur (API REST) ---
// Nécessite dans EmailJS : Account > Security > "Allow EmailJS API for non-browser applications"
const EMAILJS_SERVICE = 'service_p3hgn5k';
const EMAILJS_PUBLIC_KEY = '3Y-lF_Ed3VvuB6iVh';

async function envoyerEmail(templateId, params) {
  if (!process.env.EMAILJS_PRIVATE_KEY) throw new Error('EMAILJS_PRIVATE_KEY manquante');
  const resultat = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_id: EMAILJS_SERVICE,
      template_id: templateId,
      user_id: EMAILJS_PUBLIC_KEY,
      accessToken: process.env.EMAILJS_PRIVATE_KEY,
      template_params: params
    })
  });
  if (!resultat.ok) {
    throw new Error(`EmailJS ${resultat.status} : ${await resultat.text()}`);
  }
}

function urlSite() {
  // Fournies automatiquement par Netlify : domaine de production en production,
  // adresse du déploiement de prévisualisation sinon (tests Stripe en mode test)
  const url = process.env.CONTEXT === 'production' ? process.env.URL : (process.env.DEPLOY_PRIME_URL || process.env.URL);
  return (url || '').replace(/\/$/, '');
}

// Encapsule un handler : transforme les erreurs en réponses propres
function gerer(handler) {
  return async event => {
    try {
      return await handler(event);
    } catch (error) {
      if (error instanceof ErreurClient) return reponse(error.statusCode, { erreur: error.message });
      console.error(error);
      return reponse(500, { erreur: 'Erreur interne. Réessayez dans quelques instants.' });
    }
  };
}

module.exports = {
  admin,
  firebase,
  stripe,
  reponse,
  ErreurClient,
  utilisateurDepuisRequete,
  exigerAdmin,
  lireCorpsJSON,
  dateISOValide,
  aujourdhuiParis,
  nombreDeNuits,
  logementsEnConflit,
  sejoursSeChevauchent,
  euros,
  recapitulatifSejour,
  quotaSuivant,
  envoyerEmail,
  urlSite,
  gerer
};
