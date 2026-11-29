import { db } from './firebase-config.js';
import {
    collection,
    doc,
    getDocs,
    writeBatch
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

// Collection publique ne contenant AUCUNE donnée personnelle : logement, dates, statut.
// Les réservations complètes (nom, e-mail, téléphone, prix) restent dans "reservations",
// lisibles uniquement par leur auteur et par l'administrateur (voir firestore.rules).
const COLLECTION_DISPONIBILITES = 'disponibilites';

window.addEventListener('scroll', function() {
    const navbar = document.querySelector('.navbar');
    if (!navbar) return;
    // Seul le padding vertical change : le padding horizontal est géré par .container (responsive)
    if (window.scrollY > 50) {
        navbar.style.background = '#ffffff';
        navbar.style.paddingTop = '10px';
        navbar.style.paddingBottom = '10px';
    } else {
        navbar.style.background = 'rgba(255, 255, 255, 0.9)';
        navbar.style.paddingTop = '';
        navbar.style.paddingBottom = '';
    }
});

let reservationsData = [];

// 1. PRÉ-SÉLECTION DYNAMIQUE DEPUIS L'URL (depuis gite.html)
function preselectionnerLogementDepuisURL() {
    const urlParams = new URLSearchParams(window.location.search);
    const logementParam = urlParams.get('logement');
    if (!logementParam) return;

    const selectEl = document.getElementById('booking-logement') || document.querySelector('select[name="logement"]');
    if (!selectEl) return;

    // Correspondance entre les slugs de gite.html et les options du select
    const correspondances = {
        'domaine': 'Domaine complet',
        'communes': 'Domaine complet',
        'bergerie': 'La Bergerie',
        'ecurie': "L'Écurie",
        'etable': "L'Étable",
        'pigeonnier': 'Le Pigeonnier',
        'grenier': 'Le Grenier'
    };

    const cleCible = correspondances[logementParam.toLowerCase()] || logementParam.toLowerCase();

    for (let i = 0; i < selectEl.options.length; i++) {
        const texteOption = selectEl.options[i].text.toLowerCase();
        const valeurOption = selectEl.options[i].value.toLowerCase();

        if (texteOption.includes(cleCible.toLowerCase()) || valeurOption.includes(cleCible.toLowerCase())) {
            selectEl.selectedIndex = i;
            // Déclenche l'événement change pour forcer la mise à jour des disponibilités
            selectEl.dispatchEvent(new Event('change'));
            break;
        }
    }
}

// 2. CHARGER LES CRÉNEAUX OCCUPÉS (collection publique, sans données personnelles)
async function chargerReservations() {
    try {
        const snapshot = await getDocs(collection(db, COLLECTION_DISPONIBILITES));
        reservationsData = snapshot.docs.map(creneauDoc => ({
            ...creneauDoc.data(),
            id: creneauDoc.id
        }));
    } catch (error) {
        console.error('Impossible de charger les réservations depuis Firestore:', error);
        afficherErreur('Impossible de charger les disponibilités depuis Firebase. Veuillez actualiser la page.');
        return false;
    }

    window.reservationsData = reservationsData;
    mettreAJourDatesIndisponibles();
    return true;
}

// Obtenir le logement sélectionné dans le formulaire
function getLogementActif() {
    const select = document.querySelector('select[name="logement"]') || document.getElementById('booking-logement');
    return select ? select.value : "Domaine complet (5 logements)";
}

// Obtenir les dates indisponibles selon le logement actif
function obtenirDatesIndisponibles(logementCible) {
    const cible = logementCible || getLogementActif();
    const datesIndisponibles = new Set();

    reservationsData.forEach(reservation => {
        if (reservation.statut === 'annulee') return;

        const resLogement = reservation.logement || "Domaine complet (5 logements)";
        let estEnConflit = false;

        if (cible.includes("Domaine complet")) {
            // Le domaine complet est bloqué si N'IMPORTE QUEL logement est pris
            estEnConflit = true;
        } else if (resLogement.includes("Domaine complet")) {
            // Une réservation du domaine complet bloque toutes les chambres
            estEnConflit = true;
        } else if (resLogement === cible) {
            // Même logement ciblé
            estEnConflit = true;
        }

        if (estEnConflit && estDateISOValide(reservation.dateArrivee) && estDateISOValide(reservation.dateDepart)) {
            // Nuits occupées : arrivée incluse, départ exclu (départ 10h / arrivée 17h le même jour possible)
            for (const nuit of listerNuits(reservation.dateArrivee, reservation.dateDepart)) {
                datesIndisponibles.add(nuit);
            }
        }
    });

    return Array.from(datesIndisponibles);
}

// Liste des nuits (YYYY-MM-DD) entre l'arrivée incluse et le départ exclu
function listerNuits(dateArrivee, dateDepart) {
    const nuits = [];
    const fin = new Date(`${dateDepart}T00:00:00Z`);
    for (let d = new Date(`${dateArrivee}T00:00:00Z`); d < fin; d.setUTCDate(d.getUTCDate() + 1)) {
        nuits.push(d.toISOString().split('T')[0]);
    }
    return nuits;
}

let ecouteursDatesInstalles = false;

// Mettre à jour le calendrier et les bornes des champs input
function mettreAJourDatesIndisponibles() {
    if (typeof genererCalendrier === 'function') {
        genererCalendrier();
    }

    const inputArrivee = document.querySelector('input[name="arrivee"]');
    const inputDepart = document.querySelector('input[name="depart"]');

    if (inputArrivee && inputDepart) {
        const aujourdhui = new Date().toISOString().split('T')[0];
        inputArrivee.min = aujourdhui;

        // Écouteurs installés une seule fois (cette fonction est rappelée à chaque rechargement)
        if (ecouteursDatesInstalles) return;
        ecouteursDatesInstalles = true;

        inputArrivee.addEventListener('change', function() {
            if (this.value) {
                const dateMinDepart = new Date(this.value);
                dateMinDepart.setDate(dateMinDepart.getDate() + 1);
                inputDepart.min = dateMinDepart.toISOString().split('T')[0];

                if (inputDepart.value && inputDepart.value <= this.value) {
                    inputDepart.value = '';
                }
            }
            validerDates();
        });

        inputDepart.addEventListener('change', validerDates);
    }
}

// Validation stricte des dates par rapport au logement
function validerDates() {
    const inputArrivee = document.querySelector('input[name="arrivee"]');
    const inputDepart = document.querySelector('input[name="depart"]');
    const logement = getLogementActif();

    if (!inputArrivee || !inputDepart ||
        !estDateISOValide(inputArrivee.value) || !estDateISOValide(inputDepart.value)) {
        cacherErreur();
        return;
    }

    const dateArrivee = new Date(inputArrivee.value);
    const dateDepart = new Date(inputDepart.value);

    if (dateDepart <= dateArrivee) {
        afficherErreur("La date de départ doit être strictement postérieure à la date d'arrivée.");
        inputDepart.value = '';
        return;
    }

    const datesIndisponibles = obtenirDatesIndisponibles(logement);
    const conflitTrouve = listerNuits(inputArrivee.value, inputDepart.value)
        .some(nuit => datesIndisponibles.includes(nuit));

    if (conflitTrouve) {
        afficherErreur(`Ces dates ne sont pas disponibles pour "${logement}". Veuillez sélectionner d'autres dates ou un autre logement.`);
        inputArrivee.value = '';
        inputDepart.value = '';
    } else {
        cacherErreur();
    }
}

function afficherErreur(message) {
    let messageErreur = document.getElementById('message-erreur-dates');
    if (!messageErreur) {
        messageErreur = document.createElement('div');
        messageErreur.id = 'message-erreur-dates';
        const bookingForm = document.querySelector('.booking-form');
        if (bookingForm) bookingForm.insertBefore(messageErreur, bookingForm.firstChild);
    }
    messageErreur.textContent = message;
    messageErreur.style.display = 'block';
}

function cacherErreur() {
    const messageErreur = document.getElementById('message-erreur-dates');
    if (messageErreur) messageErreur.style.display = 'none';
}

function mettreAJourEstimationReservation() {
    const estimation = document.getElementById('booking-estimation');
    const inputArrivee = document.querySelector('input[name="arrivee"]');
    const inputDepart = document.querySelector('input[name="depart"]');
    const inputPersonnes = document.getElementById('booking-personnes');
    const serviettes = document.getElementById('booking-serviettes');
    if (!estimation || !inputArrivee || !inputDepart || !inputPersonnes || !serviettes) return;

    if (!estDateISOValide(inputArrivee.value) || !estDateISOValide(inputDepart.value)) {
        estimation.textContent = 'Sélectionnez vos dates pour obtenir une estimation.';
        return;
    }

    const arrivee = new Date(`${inputArrivee.value}T00:00:00Z`);
    const depart = new Date(`${inputDepart.value}T00:00:00Z`);
    const nuits = Math.round((depart - arrivee) / 86400000);
    const tarif = window.calculerPrixReservation(
        getLogementActif(),
        nuits,
        Number(inputPersonnes.value),
        serviettes.checked
    );
    if (!tarif) {
        estimation.textContent = 'Vérifiez la durée minimale du séjour et le nombre de personnes pour cet hébergement.';
        return;
    }

    const formatEuros = montant => `${montant.toLocaleString('fr-FR')} €`;
    estimation.textContent = `Estimation pour ${nuits} nuit${nuits > 1 ? 's' : ''} : ${formatEuros(tarif.prixHebergement)} pour l’hébergement` +
        (serviettes.checked ? ` + ${formatEuros(tarif.prixServiettes)} de serviettes` : '') +
        `, soit ${formatEuros(tarif.total)} au total.`;
}

function configurerOccupationEtEstimation() {
    const selectLogement = document.getElementById('booking-logement');
    const inputPersonnes = document.getElementById('booking-personnes');
    const inputArrivee = document.querySelector('input[name="arrivee"]');
    const inputDepart = document.querySelector('input[name="depart"]');
    const serviettes = document.getElementById('booking-serviettes');
    if (!selectLogement || !inputPersonnes) return;

    const capacites = {
        'Domaine complet (5 logements)': [10, 15],
        'La Bergerie': [1, 2],
        "L'Écurie": [1, 2],
        "L'Étable": [1, 3],
        'Le Pigeonnier': [2, 5],
        'Le Grenier': [1, 4]
    };
    const actualiserPersonnes = () => {
        const [minimum, maximum] = capacites[selectLogement.value] || [1, 15];
        inputPersonnes.min = minimum;
        inputPersonnes.max = maximum;
        if (Number(inputPersonnes.value) < minimum || Number(inputPersonnes.value) > maximum) {
            inputPersonnes.value = minimum;
        }
        mettreAJourEstimationReservation();
    };

    selectLogement.addEventListener('change', actualiserPersonnes);
    inputPersonnes.addEventListener('input', mettreAJourEstimationReservation);
    if (inputArrivee) inputArrivee.addEventListener('change', mettreAJourEstimationReservation);
    if (inputDepart) inputDepart.addEventListener('change', mettreAJourEstimationReservation);
    if (serviettes) serviettes.addEventListener('change', mettreAJourEstimationReservation);
    actualiserPersonnes();
    window.mettreAJourEstimationReservation = mettreAJourEstimationReservation;
}

function afficherSucces(message) {
    let messageSucces = document.getElementById('message-succes-dates');
    if (!messageSucces) {
        messageSucces = document.createElement('div');
        messageSucces.id = 'message-succes-dates';
        messageSucces.style.cssText = `
            background: #efe;
            border: 2px solid #3c3;
            color: #3c3;
            padding: 15px;
            border-radius: 10px;
            margin-bottom: 20px;
            font-weight: 600;
            text-align: center;
            animation: slideIn 0.3s ease;
        `;
        const bookingForm = document.querySelector('.booking-form');
        if (bookingForm) bookingForm.insertBefore(messageSucces, bookingForm.firstChild);
    }
    messageSucces.textContent = message;
    messageSucces.style.display = 'block';
    cacherErreur();
}

// 3. INITIALISATION GLOBALE
document.addEventListener('DOMContentLoaded', function() {
    // A. Pré-sélection depuis l'URL si on arrive de gite.html
    preselectionnerLogementDepuisURL();

    // B. Chargement des réservations
    chargerReservations();

    // C. Changement de logement dynamique
    const selectLogement = document.querySelector('select[name="logement"]') || document.getElementById('booking-logement');
    if (selectLogement) {
        selectLogement.addEventListener('change', function() {
            const inputArrivee = document.querySelector('input[name="arrivee"]');
            const inputDepart = document.querySelector('input[name="depart"]');
            if (inputArrivee) inputArrivee.value = '';
            if (inputDepart) inputDepart.value = '';
            
            if (typeof window.reinitialiserSelectionCalendrier === 'function') {
                window.reinitialiserSelectionCalendrier();
            }
            cacherErreur();
            mettreAJourDatesIndisponibles();
        });
    }
    configurerOccupationEtEstimation();

    // D. Gestion du formulaire de réservation
    const form = document.querySelector('.booking-form');
    if (form) {
        form.addEventListener('submit', async function(e) {
            e.preventDefault();
            try {
                await window.firebaseAuthReady;
            } catch (error) {
                console.error('Impossible de vérifier la session Firebase:', error);
                afficherErreur('Impossible de vérifier votre session. Veuillez réessayer.');
                return;
            }

            const utilisateurConnecte = window.firebaseAuth && window.firebaseAuth.currentUser;
            if (!utilisateurConnecte) {
                afficherErreur("Vous devez être connecté pour réserver. Veuillez vous connecter ou vous inscrire.");
                return;
            }

            if (!await chargerReservations()) return;

            const inputArrivee = document.querySelector('input[name="arrivee"]');
            const inputDepart = document.querySelector('input[name="depart"]');
            const inputNom = document.querySelector('input[name="nom"]');
            const inputEmail = document.querySelector('input[name="email"]');
            const inputMessage = document.querySelector('textarea[name="message"]');
            const inputPersonnes = document.getElementById('booking-personnes');
            const inputServiettes = document.getElementById('booking-serviettes');
            const logementChoisi = getLogementActif();

            // 2. Vérification des dates
            if (!inputArrivee || !inputDepart || !inputArrivee.value || !inputDepart.value) {
                afficherErreur("Veuillez sélectionner les dates d'arrivée et de départ.");
                return;
            }

            const dateArrivee = new Date(inputArrivee.value);
            const dateDepart = new Date(inputDepart.value);
            const nom = inputNom ? inputNom.value.trim() : '';
            const email = inputEmail ? inputEmail.value.trim() : '';
            const message = inputMessage ? inputMessage.value.trim() : '';
            const logementsAutorises = Array.from(document.getElementById('booking-logement').options, option => option.value);

            if (nom.length < 2 || nom.length > 100 ||
                !/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(nom) ||
                !estEmailValide(email) ||
                message.length > 2000 || contientContenuDangereux(message) ||
                !logementsAutorises.includes(logementChoisi)) {
                afficherErreur('Vérifiez votre nom, votre e-mail et votre message (2 000 caractères maximum, sans balisage HTML).');
                return;
            }

            if (dateDepart <= dateArrivee) {
                afficherErreur("La date de départ doit être strictement postérieure à la date d'arrivée.");
                inputDepart.value = '';
                return;
            }

            const nombrePersonnes = inputPersonnes ? Number(inputPersonnes.value) : NaN;
            const nuits = Math.round((dateDepart - dateArrivee) / 86400000);
            const estimationPrix = window.calculerPrixReservation(
                logementChoisi,
                nuits,
                nombrePersonnes,
                !!(inputServiettes && inputServiettes.checked)
            );
            if (!estimationPrix) {
                afficherErreur('Vérifiez la durée minimale du séjour et le nombre de personnes pour cet hébergement.');
                return;
            }
            const optionServiettes = !!(inputServiettes && inputServiettes.checked);

            // 3. Conflit spécifique au logement
            const datesIndisponibles = obtenirDatesIndisponibles(logementChoisi);
            const conflitTrouve = listerNuits(inputArrivee.value, inputDepart.value)
                .some(nuit => datesIndisponibles.includes(nuit));

            if (conflitTrouve) {
                afficherErreur(`Les dates sélectionnées sont déjà réservées pour "${logementChoisi}".`);
                return;
            }

            // 4. Enregistrement Firestore : réservation privée + créneau public, en une écriture atomique
            const profil = window.utilisateurFirebase || {};
            const telephone = typeof profil.telephone === 'string' && estTelephoneValide(profil.telephone)
                ? profil.telephone
                : '';
            const nouvelleReservation = {
                uid: utilisateurConnecte.uid,
                nom: nom,
                email: utilisateurConnecte.email || email,
                telephone: telephone,
                logement: logementChoisi,
                dateArrivee: inputArrivee.value,
                dateDepart: inputDepart.value,
                nbPersonnes: estimationPrix.nbPersonnes,
                nombreNuits: nuits,
                optionServiettes: estimationPrix.optionServiettes,
                prixServiettes: estimationPrix.prixServiettes,
                prixTotal: estimationPrix.prixTotal,
                statut: 'en-attente',
                message: message,
                dateCreation: new Date().toISOString()
            };

            try {
                const reservationRef = doc(collection(db, 'reservations'));
                const creneauPublic = {
                    logement: nouvelleReservation.logement,
                    dateArrivee: nouvelleReservation.dateArrivee,
                    dateDepart: nouvelleReservation.dateDepart,
                    statut: nouvelleReservation.statut
                };
                const batch = writeBatch(db);
                batch.set(reservationRef, nouvelleReservation);
                batch.set(doc(db, COLLECTION_DISPONIBILITES, reservationRef.id), creneauPublic);
                await batch.commit();
                reservationsData.push({ ...creneauPublic, id: reservationRef.id });
                window.reservationsData = reservationsData;
            } catch (error) {
                console.error('Impossible d’enregistrer la réservation dans Firestore:', error);
                afficherErreur('Impossible d’enregistrer la demande dans Firebase. Veuillez réessayer.');
                return;
            }

            const detailSejour = [
                `Hébergement : ${logementChoisi}`,
                `Dates : du ${inputArrivee.value} au ${inputDepart.value} (${nuits} nuit${nuits > 1 ? 's' : ''})`,
                `Nombre de personnes : ${estimationPrix.nbPersonnes}`,
                `Linge de lit : inclus`,
                `Serviettes : ${optionServiettes ? `Oui (+${estimationPrix.prixServiettes.toLocaleString('fr-FR')} €)` : 'Non'}`,
                `Montant total estimé : ${estimationPrix.prixTotal.toLocaleString('fr-FR')} €`
            ].join('\n');
            const erreursEmail = [];
            if (!window.emailjs || typeof window.emailjs.send !== 'function') {
                erreursEmail.push('EmailJS est indisponible');
                console.error('Les notifications de réservation n’ont pas été envoyées : EmailJS est indisponible.');
            } else {
                try {
                    await window.emailjs.send('service_p3hgn5k', 'template_dy98wud', {
                        type_notification: 'Nouvelle demande de réservation',
                        nom_contact: nom,
                        email_contact: email,
                        tel_contact: telephone || 'Non renseigné',
                        contenu_details: `${detailSejour}${message ? `\nRemarque : ${message}` : ''}`
                    });
                } catch (error) {
                    console.error('Impossible d’envoyer l’alerte de réservation au propriétaire:', error);
                    erreursEmail.push('l’alerte au propriétaire');
                }

                try {
                    await window.emailjs.send('service_p3hgn5k', 'template_8ng5jpb', {
                        email_destinataire: email,
                        sujet: 'Demande de réservation reçue — Une étape à Sailly-Au-Bois',
                        to_name: nom,
                        message_intro: `Nous avons bien reçu votre demande pour "${logementChoisi}". Elle reste en attente de confirmation par le propriétaire.`,
                        details_complementaires: detailSejour,
                        action_button_text: 'Consulter mon espace client',
                        action_link: `${window.location.origin}/mon-compte.html`,
                        message_outro: 'Vous serez informé dès que le propriétaire aura étudié votre demande. Rappel : arrivée à partir de 17h, départ avant 10h, remise des clés par le propriétaire.'
                    });
                } catch (error) {
                    console.error('Impossible d’envoyer le récapitulatif de réservation au client:', error);
                    erreursEmail.push('le récapitulatif client');
                }
            }

            mettreAJourDatesIndisponibles();
            const messageConfirmation = `✅ Votre demande de séjour est enregistrée.\n${detailSejour}` +
                (erreursEmail.length ? `\n\nL’envoi de ${erreursEmail.join(' et ')} a échoué. Votre demande reste bien enregistrée dans votre espace client.` : '');
            afficherSucces(messageConfirmation);

            setTimeout(() => {
                window.location.href = 'mon-compte.html';
            }, 5000);
        });
    }

    if (typeof gererAffichageReservation === 'function') {
        gererAffichageReservation();
    }
});