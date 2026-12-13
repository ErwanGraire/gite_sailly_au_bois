// Importation de Firebase depuis les serveurs officiels (CDN)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth, sendEmailVerification, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// Configuration publique du projet Firebase (la sécurité repose sur les règles Firestore)
const firebaseConfig = {
  apiKey: "AIzaSyAnpeURRQ6268bj1AhWsAS6wh5eg02n1HI",
  authDomain: "gite-sailly-au-bois.firebaseapp.com",
  projectId: "gite-sailly-au-bois",
  storageBucket: "gite-sailly-au-bois.firebasestorage.app",
  messagingSenderId: "804129214683",
  appId: "1:804129214683:web:d8e457877927cf0b69fcfe",
  measurementId: "G-JPZ0P95DZ6"
};

// Initialisation
const app = initializeApp(firebaseConfig);

// Exportation des outils d'Authentification et de Base de données pour les autres fichiers
export const auth = getAuth(app);
export const db = getFirestore(app);

// E-mails natifs Firebase (vérification d'adresse, mot de passe oublié) en français
auth.languageCode = 'fr';

// --- E-mails de compte : point d'entrée unique pour tout le site ---
// Après le clic dans l'e-mail, Firebase affiche un bouton « Continuer » vers cette page du site
// (le domaine doit figurer dans Authentication > Settings > Authorized domains).
function lienDeRetour(page) {
    return { url: `${window.location.origin}/${page}` };
}

export function envoyerEmailVerification(user) {
    return sendEmailVerification(user, lienDeRetour('mon-compte.html'));
}

export function envoyerEmailReinitialisation(email) {
    return sendPasswordResetEmail(auth, email, lienDeRetour('auth.html'));
}

// Textes affichés après un envoi, identiques sur toutes les pages
export const MESSAGES_EMAIL_COMPTE = {
    verificationEnvoyee: email =>
        `Un e-mail de confirmation vient d’être envoyé à ${email}. Cliquez sur le lien qu’il contient pour activer votre compte ` +
        '(pensez à vérifier vos courriers indésirables). Tant que votre adresse n’est pas confirmée, vous ne pouvez ni réserver ni consulter vos réservations.',
    verificationTropRapprochee: 'Un e-mail vient déjà d’être envoyé. Patientez quelques minutes avant d’en demander un nouveau, et vérifiez vos courriers indésirables.',
    verificationEchec: 'Impossible d’envoyer l’e-mail de confirmation pour le moment. Veuillez réessayer dans quelques instants.',
    reinitialisationEnvoyee: email =>
        `Si un compte existe pour ${email}, un e-mail contenant un lien de réinitialisation vient de lui être envoyé. ` +
        'Le lien est valable 1 heure. Pensez à vérifier vos courriers indésirables.'
};
