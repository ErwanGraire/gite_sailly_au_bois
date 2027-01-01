import { auth, db } from './firebase-config.js';
import {
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signOut
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    writeBatch
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

// L'accès admin exige Firebase Auth + e-mail vérifié + users/{uid}.role === "admin".
// Aucune donnée d'identification n'est stockée dans le code. La vraie protection est
// assurée côté serveur par les règles Firestore (voir firestore.rules).
const COLLECTION_DISPONIBILITES = 'disponibilites';

let statutFiltreActif = 'en-attente';
let sessionAdminValidee = false;
let usersAdmin = [];
let reservationsAdmin = [];

async function chargerReservationsFirestore() {
    const snapshot = await getDocs(collection(db, 'reservations'));
    reservationsAdmin = snapshot.docs.map(reservationDoc => ({
        ...reservationDoc.data(),
        id: reservationDoc.id
    }));
    window.reservationsData = reservationsAdmin;
    return reservationsAdmin;
}

async function enregistrerReservationFirestore(reservation) {
    const { id, ...donnees } = reservation;
    await setDoc(doc(db, 'reservations', id), donnees);
}

// Copie publique (sans données personnelles) d'une réservation, lue par le calendrier client
function creneauPublic(reservation) {
    return {
        logement: typeof reservation.logement === 'string' ? reservation.logement : 'Domaine complet',
        dateArrivee: reservation.dateArrivee,
        dateDepart: reservation.dateDepart,
        statut: reservation.statut
    };
}

// Met la collection publique "disponibilites" en cohérence avec "reservations" :
// crée les créneaux manquants (anciennes réservations), corrige les statuts, supprime les orphelins.
function acomptePaye(res) {
    return !!(res && res.paiement && res.paiement.statut === 'paye');
}

// Appel d'une fonction Netlify réservée à l'admin (jeton Firebase vérifié côté serveur)
async function appelerFonctionAdmin(nom, corps) {
    const utilisateur = auth.currentUser;
    if (!utilisateur) throw new Error('Session expirée : reconnectez-vous.');
    const jeton = await utilisateur.getIdToken();
    const reponse = await fetch(`/.netlify/functions/${nom}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` },
        body: JSON.stringify(corps)
    });
    const resultat = await reponse.json().catch(() => ({}));
    if (!reponse.ok) throw new Error(resultat.erreur || `Erreur serveur (${reponse.status}).`);
    return resultat;
}

async function synchroniserDisponibilites() {
    const snapshot = await getDocs(collection(db, COLLECTION_DISPONIBILITES));
    const existants = new Map(snapshot.docs.map(d => [d.id, d.data()]));
    const operations = [];

    reservationsAdmin.forEach(res => {
        if (!estDateISOValide(res.dateArrivee) || !estDateISOValide(res.dateDepart)) return;
        const attendu = creneauPublic(res);
        const actuel = existants.get(res.id);
        if (!actuel || ['logement', 'dateArrivee', 'dateDepart', 'statut'].some(cle => actuel[cle] !== attendu[cle])) {
            operations.push(batch => batch.set(doc(db, COLLECTION_DISPONIBILITES, res.id), attendu));
        }
        existants.delete(res.id);
    });
    existants.forEach((_, id) => {
        operations.push(batch => batch.delete(doc(db, COLLECTION_DISPONIBILITES, id)));
    });

    for (let i = 0; i < operations.length; i += 400) {
        const batch = writeBatch(db);
        operations.slice(i, i + 400).forEach(op => op(batch));
        await batch.commit();
    }
}

async function chargerUtilisateursFirestore() {
    const snapshot = await getDocs(collection(db, 'users'));
    usersAdmin = snapshot.docs.map(userDoc => ({ ...userDoc.data(), uid: userDoc.id }));
    return usersAdmin;
}

function afficherErreurChargementReservations(error) {
    console.error('Impossible de charger les réservations Firestore:', error);
    const resBody = document.getElementById('admin-res-body');
    const calendar = document.getElementById('calendar-container');
    const message = 'Impossible de charger les réservations depuis Firebase. Vérifiez la connexion et les règles Firestore.';
    if (resBody) resBody.textContent = message;
    if (calendar) calendar.textContent = message;
}

document.addEventListener('DOMContentLoaded', function() {
    const resBody = document.getElementById('admin-res-body');
    if (resBody) {
        resBody.addEventListener('click', function(event) {
            const button = event.target.closest('button[data-action][data-id]');
            if (!button) return;

            const id = button.dataset.id;
            if (!id) return;

            switch (button.dataset.action) {
                case 'edit':
                    ouvrirModalEdition(id);
                    break;
                case 'delete':
                    supprimerReservation(id);
                    break;
                case 'refuse':
                    demanderRefus(id);
                    break;
                case 'validate':
                    demanderValidation(id);
                    break;
                case 'hide':
                    changerMasquage(id, true);
                    break;
            }
        });
    }
    // Tableau « Clients enregistrés » : historique du client (clé = e-mail normalisé)
    const usersBody = document.getElementById('admin-users-body');
    if (usersBody) {
        usersBody.addEventListener('click', function(event) {
            const button = event.target.closest('button[data-action="history"][data-email]');
            if (button) ouvrirHistoriqueClient(button.dataset.email);
        });
    }
    const recherche = document.getElementById('recherche-client');
    if (recherche) recherche.addEventListener('input', afficherClientsAdmin);

    // Modale historique : seule action possible, réafficher une réservation masquée
    const historique = document.getElementById('historique-client-contenu');
    if (historique) {
        historique.addEventListener('click', function(event) {
            const button = event.target.closest('button[data-action="unhide"][data-id]');
            if (button) changerMasquage(button.dataset.id, false);
        });
    }
    verifierSessionAdmin();
});

function lireReservationsAdmin() {
    return reservationsAdmin;
}

// 1. GESTION DE SESSION (Firebase Auth + rôle Firestore, rien en localStorage)
// Renvoie 'admin', 'non-verifie' (rôle admin mais e-mail non vérifié) ou 'refuse'.
async function statutCompteAdmin(user) {
    if (!user) return 'refuse';
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    if (!userSnap.exists() || userSnap.data().role !== 'admin') return 'refuse';
    if (!user.emailVerified) {
        await user.reload();
        if (!user.emailVerified) return 'non-verifie';
    }
    // Les règles Firestore et les fonctions Netlify lisent email_verified dans le JETON
    const jeton = await user.getIdTokenResult();
    if (jeton.claims.email_verified !== true) await user.getIdToken(true);
    return 'admin';
}

function afficherErreurAdmin(message, lienVerification = false) {
    const errorMsg = document.getElementById('admin-error');
    if (!errorMsg) return;
    errorMsg.textContent = message;
    if (lienVerification) {
        const lien = document.createElement('a');
        lien.href = 'mon-compte.html';
        lien.textContent = 'Recevoir le lien depuis Mon compte';
        lien.style.cssText = 'display:block; margin-top:6px; color:inherit; font-weight:700;';
        errorMsg.append(lien);
    }
    errorMsg.style.display = 'block';
}

function afficherOverlayConnexion(visible) {
    const overlay = document.getElementById('admin-login-overlay');
    if (overlay) overlay.style.display = visible ? 'flex' : 'none';
}

function viderTableauxAdmin() {
    reservationsAdmin = [];
    usersAdmin = [];
    window.reservationsData = [];
    const resBody = document.getElementById('admin-res-body');
    const usersBody = document.getElementById('admin-users-body');
    const calendar = document.getElementById('calendar-container');
    if (resBody) resBody.replaceChildren();
    if (usersBody) usersBody.replaceChildren();
    if (calendar) calendar.replaceChildren();
}

function verifierSessionAdmin() {
    // Ancienne clé de session locale : supprimée, elle ne donne plus aucun accès
    supprimerStockageSecurise('sessionAdminActive');
    afficherOverlayConnexion(true);

    onAuthStateChanged(auth, async user => {
        if (!user) {
            sessionAdminValidee = false;
            viderTableauxAdmin();
            afficherOverlayConnexion(true);
            return;
        }
        try {
            const statut = await statutCompteAdmin(user);
            if (statut === 'admin') {
                if (!sessionAdminValidee) {
                    sessionAdminValidee = true;
                    afficherOverlayConnexion(false);
                    await chargerDonneesAdmin({ synchroniser: true });
                }
            } else {
                sessionAdminValidee = false;
                viderTableauxAdmin();
                afficherOverlayConnexion(true);
                // Session conservée : elle permet de demander le lien depuis « Mon compte »
                if (statut === 'non-verifie') {
                    afficherErreurAdmin("Accès refusé : l'adresse e-mail de ce compte n'est pas vérifiée.", true);
                }
            }
        } catch (error) {
            console.error('Impossible de vérifier le rôle administrateur :', error);
            sessionAdminValidee = false;
            viderTableauxAdmin();
            afficherOverlayConnexion(true);
        }
    });
}

async function tentativeConnexionAdmin() {
    const emailSaisi = document.getElementById('admin-email').value.trim();
    const passSaisi = document.getElementById('admin-password').value;
    const errorMsg = document.getElementById('admin-error');
    errorMsg.style.display = 'none';

    if (!estEmailValide(emailSaisi) || !passSaisi) {
        errorMsg.textContent = 'Saisissez votre e-mail et votre mot de passe.';
        errorMsg.style.display = 'block';
        return;
    }

    let userCredential;
    try {
        userCredential = await signInWithEmailAndPassword(auth, emailSaisi, passSaisi);
    } catch (error) {
        console.error('Erreur connexion admin :', error);
        errorMsg.textContent = 'Identifiants incorrects.';
        errorMsg.style.display = 'block';
        return;
    }

    try {
        if (await statutCompteAdmin(userCredential.user) === 'refuse') {
            await signOut(auth);
            afficherErreurAdmin("Accès refusé : ce compte n'est pas administrateur.");
        }
        // Si le compte est admin, onAuthStateChanged masque l'overlay et charge les données
        // (ou affiche le message « e-mail non vérifié »).
    } catch (error) {
        console.error('Impossible de vérifier le rôle administrateur :', error);
        await signOut(auth).catch(() => {});
        errorMsg.textContent = 'Impossible de vérifier vos droits. Réessayez.';
        errorMsg.style.display = 'block';
    }
}

async function deconnecterAdmin() {
    try {
        await signOut(auth);
    } catch (error) {
        console.error('Erreur lors de la déconnexion :', error);
        alert('La déconnexion a échoué. Veuillez réessayer.');
        return;
    }
    supprimerStockageSecurise('sessionAdminActive');
    window.location.href = 'index.html';
}

// 2. GESTION DES ONGLETS
// Date du jour locale au format AAAA-MM-JJ, comparable directement aux dates stockées
// (toISOString() passerait en UTC et décalerait le jour autour de minuit).
function dateDuJourLocale() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Séjour terminé : départ strictement avant aujourd'hui (un départ le jour même reste "à venir").
// Une date de départ absente ou invalide reste dans "à venir" pour ne pas être perdue de vue.
function sejourTermine(res, aujourdhui) {
    return estDateISOValide(res.dateDepart) && res.dateDepart < aujourdhui;
}

// Masquage d'affichage (champ masqueeAdmin) : la réservation reste en base, disparaît des
// onglets et compteurs, et reste consultable dans l'historique du client.
function estMasquee(res) {
    return res.masqueeAdmin === true;
}

// Seuls les dossiers clos peuvent être masqués : annulés ou refusés (sans acompte restant à
// rembourser), séjours validés terminés, et demandes jamais traitées dont les dates sont
// passées (sans acompte à rembourser). Les blocages manuels se gèrent avec « Débloquer ».
function peutEtreMasquee(res, aujourdhui) {
    if (res.source === 'manuel' || estMasquee(res)) return false;
    if (res.statut === 'annulee') return !acomptePaye(res);
    if (res.statut === 'confirmee') return sejourTermine(res, aujourdhui);
    return sejourTermine(res, aujourdhui) && !acomptePaye(res);
}

// Clé d'identification d'un client pour l'historique (e-mail normalisé)
function cleClient(res) {
    return typeof res.email === 'string' ? res.email.trim().toLowerCase() : '';
}

// Onglets : chaque clé filtre les réservations (non masquées) et définit leur tri.
const ONGLETS_STATUT = {
    'en-attente': {
        filtre: r => r.statut === 'en-attente',
        tri: (a, b) => String(a.dateArrivee).localeCompare(String(b.dateArrivee))
    },
    'confirmee-a-venir': {
        filtre: (r, aujourdhui) => r.statut === 'confirmee' && !sejourTermine(r, aujourdhui),
        tri: (a, b) => String(a.dateArrivee).localeCompare(String(b.dateArrivee))
    },
    'confirmee-passee': {
        filtre: (r, aujourdhui) => r.statut === 'confirmee' && sejourTermine(r, aujourdhui),
        tri: (a, b) => String(b.dateDepart).localeCompare(String(a.dateDepart)) ||
            String(b.dateArrivee).localeCompare(String(a.dateArrivee))
    },
    'annulee': {
        filtre: r => r.statut === 'annulee',
        tri: (a, b) => String(a.dateArrivee).localeCompare(String(b.dateArrivee))
    },
    'tous': {
        filtre: () => true,
        tri: (a, b) => String(a.dateArrivee).localeCompare(String(b.dateArrivee))
    }
};

function activerOnglet(statut) {
    statutFiltreActif = statut;
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.status === statut);
    });
}

function changerOngletStatut(nouveauStatut) {
    if (!Object.hasOwn(ONGLETS_STATUT, nouveauStatut)) return;
    activerOnglet(nouveauStatut);
    chargerDonneesAdmin();
}

// 2 bis. BANDEAUX DU PLANNING (lecture seule : toute action se fait dans le tableau du bas)
const TEINTES_LOGEMENT = {
    'La Bergerie': '#1d4ed8',
    "L'Écurie": '#7e22ce',
    "L'Étable": '#0f766e',
    'Le Pigeonnier': '#be185d',
    'Le Grenier': '#c2410c'
};
const TEINTE_DOMAINE = '#1e293b';

function logementReservation(res) {
    return typeof res.logement === 'string' && res.logement ? res.logement : 'Domaine complet';
}

function apparenceBandeau(res) {
    if (res.source === 'manuel') return { classe: 'bandeau-bloque', libelle: 'Bloqué par l\'hôte' };
    if (res.statut === 'confirmee') return { classe: 'bandeau-confirmee', libelle: 'Validée' };
    if (res.statut === 'attente-paiement') return { classe: 'bandeau-attente', libelle: 'Paiement en cours' };
    return { classe: 'bandeau-attente', libelle: 'À traiter' };
}

function reservationsDuPlanning(logementActif) {
    return lireReservationsAdmin().filter(r => {
        if (r.statut === 'annulee' || estMasquee(r)) return false;
        if (!estDateISOValide(r.dateArrivee) || !estDateISOValide(r.dateDepart)) return false;
        const logement = logementReservation(r);
        return logementActif === 'Vue Globale' || logementActif.includes('Domaine complet') ||
            logement.includes('Domaine complet') || logement === logementActif;
    }).sort((a, b) => a.dateArrivee.localeCompare(b.dateArrivee) ||
        b.dateDepart.localeCompare(a.dateDepart) || String(a.id).localeCompare(String(b.id)));
}

function jourSuivantISO(dateISO) {
    const d = new Date(`${dateISO}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

function creerBandeau(res, debut, fin, ligne, dates) {
    const { classe, libelle } = apparenceBandeau(res);
    const logement = logementReservation(res);
    const nom = res.nom || 'Client sans nom';
    const bandeau = document.createElement('button');
    bandeau.type = 'button';
    bandeau.className = `bandeau-sejour ${classe}`;
    // Le séjour commence avant ou se poursuit après ce segment de semaine
    bandeau.classList.toggle('suite-avant', dates[debut] > res.dateArrivee);
    bandeau.classList.toggle('suite-apres', jourSuivantISO(dates[fin]) < res.dateDepart);
    bandeau.style.gridArea = `${ligne + 1} / ${debut + 1} / auto / ${fin + 2}`;
    bandeau.style.setProperty('--teinte-logement', TEINTES_LOGEMENT[logement] || TEINTE_DOMAINE);
    bandeau.title = `${nom}\n${logement}\nDu ${res.dateArrivee} au ${res.dateDepart}\nStatut : ${libelle}`;
    bandeau.setAttribute('aria-label', bandeau.title.replaceAll('\n', ', '));
    const texte = document.createElement('span');
    texte.className = 'bandeau-texte';
    const client = document.createElement('strong');
    client.textContent = nom;
    texte.append(client, ` ${logement}`);
    bandeau.append(texte);
    bandeau.addEventListener('click', () => afficherDetailPlanning(res));
    return bandeau;
}

// Appelée par genererCalendrier() : superpose à chaque semaine une couche de même largeur.
// Comme les cases, un bandeau couvre les nuits occupées (jour de départ exclu).
function afficherBandeauxPlanning(grille, logementActif) {
    fermerDetailPlanning();
    const cases = [...grille.children];
    // Placement explicite : sinon la grille décalerait les cases autour des couches ajoutées
    cases.forEach((el, i) => {
        el.style.gridArea = `${Math.floor(i / 7) + 1} / ${i % 7 + 1}`;
    });
    const reservations = reservationsDuPlanning(logementActif);

    for (let i = 7; i < cases.length; i += 7) {
        const dates = cases.slice(i, i + 7).map(el => el.dataset.date);
        const couche = document.createElement('div');
        couche.className = 'bandeaux-semaine';
        couche.style.gridRow = String(i / 7 + 1);
        const finDeLigne = []; // dernière colonne occupée, pour chaque ligne empilée

        reservations.forEach(res => {
            const occupe = date => date && date >= res.dateArrivee && date < res.dateDepart;
            const debut = dates.findIndex(occupe);
            if (debut === -1) return;
            const fin = dates.findLastIndex(occupe);
            let ligne = finDeLigne.findIndex(colonne => colonne < debut);
            if (ligne === -1) ligne = finDeLigne.length;
            finDeLigne[ligne] = fin;
            couche.append(creerBandeau(res, debut, fin, ligne, dates));
        });
        if (couche.children.length) grille.append(couche);
    }
}

function fermerDetailPlanning() {
    const detail = document.getElementById('planning-detail');
    if (detail) detail.replaceChildren();
}

function afficherDetailPlanning(res) {
    const detail = document.getElementById('planning-detail');
    if (!detail) return;
    detail.innerHTML = `
        <div class="planning-detail-carte">
            <div>
                <strong>${echapperHTML(res.nom || 'Client sans nom')}</strong>
                <span class="logement-tag">${echapperHTML(logementReservation(res))}</span>
                ${badgeStatutAdmin(res)}
                <p>Du <strong>${echapperHTML(res.dateArrivee)}</strong> au <strong>${echapperHTML(res.dateDepart)}</strong></p>
            </div>
            <button type="button" class="btn-action btn-voir-fiche">Voir la fiche en bas &darr;</button>
        </div>
    `;
    detail.querySelector('.btn-voir-fiche').addEventListener('click', () => allerVersFiche(res.id));
    detail.scrollIntoView({ behavior: comportementDefilement(), block: 'nearest' });
}

function comportementDefilement() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

// Ouvre l'onglet contenant la réservation, défile jusqu'à sa ligne et la surligne
function allerVersFiche(id) {
    const res = lireReservationsAdmin().find(r => r.id === id);
    if (!res) return;
    const aujourdhui = dateDuJourLocale();
    if (!ONGLETS_STATUT[statutFiltreActif].filtre(res, aujourdhui)) {
        activerOnglet(Object.keys(ONGLETS_STATUT).find(cle => ONGLETS_STATUT[cle].filtre(res, aujourdhui)));
    }
    const filtre = document.getElementById('filtre-table-logement');
    if (filtre && !logementReservation(res).includes(filtre.value)) filtre.value = 'tous';
    afficherDonneesAdmin(lireReservationsAdmin());

    const fiche = [...document.querySelectorAll('#admin-res-body tr')].find(tr => tr.dataset.reservationId === id);
    if (!fiche) return;
    fiche.tabIndex = -1;
    fiche.focus({ preventScroll: true });
    fiche.scrollIntoView({ behavior: comportementDefilement(), block: 'center', inline: 'start' });
    fiche.classList.add('fiche-surlignee');
    setTimeout(() => fiche.classList.remove('fiche-surlignee'), 3500);
}

// 3. CHARGEMENT ET RENDU DU TABLEAU DE BORD
async function chargerDonneesAdmin(options = {}) {
    if (!sessionAdminValidee) return false;
    try {
        const reservations = await chargerReservationsFirestore();
        try {
            await chargerUtilisateursFirestore();
        } catch (error) {
            console.error('Impossible de charger les utilisateurs Firestore :', error);
            usersAdmin = null;
        }
        if (typeof genererCalendrier === 'function') {
            genererCalendrier();
        }
        afficherDonneesAdmin(reservations);

        if (options.synchroniser) {
            synchroniserDisponibilites().catch(error => {
                console.error('Synchronisation des créneaux publics impossible :', error);
            });
        }
        return true;
    } catch (error) {
        afficherErreurChargementReservations(error);
        return false;
    }
}

// Lignes "REMARQUE & INFOS" : jamais de undefined, compatibles anciennes réservations
function construireInfosReservation(res) {
    const infos = typeof window.extraireInfosTarifaires === 'function'
        ? window.extraireInfosTarifaires(res)
        : { nbPersonnes: null, optionServiettes: null, prixServiettes: null, prixTotal: null, nuits: null, prixRecalcule: false };
    const euros = montant => `${Number(montant).toLocaleString('fr-FR')} €`;
    const lignes = [];

    if (infos.prixTotal !== null && infos.prixTotal >= 0) {
        lignes.push(`<div><strong>💰 Total : ${euros(infos.prixTotal)}</strong>${infos.prixRecalcule ? ' <small style="color:#94a3b8;" title="Montant non enregistré à la réservation, recalculé avec la grille actuelle">(recalculé)</small>' : ''}</div>`);
    }
    const details = [];
    if (infos.nuits !== null) details.push(`🌙 ${infos.nuits} nuit${infos.nuits > 1 ? 's' : ''}`);
    if (infos.nbPersonnes !== null) details.push(`👥 ${infos.nbPersonnes} pers.`);
    if (details.length) lignes.push(`<div>${details.join(' · ')}</div>`);
    if (infos.optionServiettes !== null) {
        const detailPrix = infos.optionServiettes && infos.prixServiettes !== null ? ` (+${euros(infos.prixServiettes)})` : '';
        lignes.push(`<div>🧺 Serviettes : ${infos.optionServiettes ? `Oui${detailPrix}` : 'Non'}</div>`);
    }
    const paiement = res.paiement;
    if (paiement && typeof paiement === 'object') {
        const eurosCentimes = c => Number.isFinite(c) ? euros(c / 100) : '—';
        const libelles = {
            'en-cours': ['#b45309', '⏳ Paiement en cours'],
            paye: ['#15803d', `💳 Acompte payé : ${eurosCentimes(paiement.montantPayeCentimes ?? paiement.montantAcompteCentimes)} · solde sur place : ${eurosCentimes(paiement.montantSoldeCentimes)}`],
            rembourse: ['#64748b', `↩️ Acompte remboursé : ${eurosCentimes(paiement.montantRembourseCentimes)}`],
            conserve: ['#64748b', `🔒 Acompte conservé (annulation client) : ${eurosCentimes(paiement.montantPayeCentimes ?? paiement.montantAcompteCentimes)}`]
        };
        const [couleur, texte] = libelles[paiement.statut] || ['#64748b', '💳 Paiement : statut inconnu'];
        lignes.push(`<div style="color:${couleur}; font-weight:600;">${echapperHTML(texte)}</div>`);
    }
    return { lignes, infos };
}

function afficherDonneesAdmin(reservations) {
    if (!Array.isArray(reservations)) {
        const resBody = document.getElementById('admin-res-body');
        if (resBody) resBody.textContent = 'Les données des réservations Firebase sont invalides.';
        return;
    }

    // A. Compteurs d'onglets (date du jour calculée une seule fois pour tout le rendu).
    // Les réservations masquées n'apparaissent dans aucun onglet ni compteur.
    const aujourdhui = dateDuJourLocale();
    const visibles = reservations.filter(r => !estMasquee(r));
    const compteurs = {
        'count-attente': 'en-attente',
        'count-validees-a-venir': 'confirmee-a-venir',
        'count-validees-passees': 'confirmee-passee',
        'count-annulees': 'annulee',
        'count-toutes': 'tous'
    };
    Object.entries(compteurs).forEach(([idCompteur, onglet]) => {
        const el = document.getElementById(idCompteur);
        if (el) el.textContent = visibles.filter(r => ONGLETS_STATUT[onglet].filtre(r, aujourdhui)).length;
    });

    // B. Filtrage
    const onglet = ONGLETS_STATUT[statutFiltreActif] || ONGLETS_STATUT.tous;
    const filtreLogement = (document.getElementById('filtre-table-logement') || {}).value || 'tous';
    let listeFiltree = visibles.filter(r => onglet.filtre(r, aujourdhui));

    if (filtreLogement !== 'tous') {
        listeFiltree = listeFiltree.filter(r =>
            typeof r.logement === 'string' && r.logement.includes(filtreLogement)
        );
    }

    // C. Tri propre à l'onglet (dates AAAA-MM-JJ : l'ordre alphabétique est l'ordre chronologique)
    listeFiltree.sort(onglet.tri);

    // D. Affichage tableau
    const resBody = document.getElementById('admin-res-body');
    if (resBody) {
        if (listeFiltree.length === 0) {
            resBody.innerHTML = `
                <tr>
                    <td colspan="6" style="text-align:center; padding: 40px; color: #94a3b8;">
                        Aucun élément dans cette vue.
                    </td>
                </tr>
            `;
        } else {
            resBody.innerHTML = listeFiltree.map(res => {
                const estManuel = res.source === 'manuel';
                const reservationId = typeof res.id === 'string' ? echapperHTML(res.id) : '';
                const actionsPermises = reservationId.length > 0;
                const nom = echapperHTML(res.nom || '');
                const email = echapperHTML(res.email || '');
                const telephoneBrut = typeof res.telephone === 'string' ? res.telephone : '';
                const telephone = echapperHTML(telephoneBrut);
                const logement = echapperHTML(res.logement || 'Domaine complet');
                const dateArrivee = echapperHTML(res.dateArrivee || '');
                const dateDepart = echapperHTML(res.dateDepart || '');
                const message = echapperHTML(res.message || '');
                const infosReservation = estManuel ? [] : construireInfosReservation(res).lignes;
                if (message) {
                    infosReservation.push(`<div style="margin-top: 4px;"><em>« ${message} »</em></div>`);
                }

                // Colonne Client / Origine
                let colonneClient = '';
                if (estManuel) {
                    colonneClient = `
                        <span style="background: #f1f5f9; color: #475569; padding: 2px 8px; border-radius: 4px; font-size: 0.72rem; font-weight: 700;">BLOQUÉ HÔTE</span><br>
                        <strong>${nom}</strong>
                        ${estTelephoneValide(telephoneBrut) ? `<br><small style="color:#0284c7;"><a href="tel:${telephone}" style="color:inherit; text-decoration:none;">📞 ${telephone}</a></small>` : ''}
                        ${res.email && res.email !== 'proprietaire@gite-sailly.fr' ? `<br><small style="color:#64748b;">✉️ ${email}</small>` : ''}
                    `;
                } else {
                    colonneClient = `
                        <strong>${nom}</strong><br>
                        <small style="color: #64748b;">${email}</small>
                        ${estTelephoneValide(telephoneBrut) ? `<br><small style="color:#0284c7;"><a href="tel:${telephone}" style="color:inherit; text-decoration:none;">📞 ${telephone}</a></small>` : ''}
                    `;
                }

                const badgeHtml = badgeStatutAdmin(res);

                // Boutons d'actions sécurisés avec anti-missclick
                let actionsHtml = '';

                if (actionsPermises) {
                    actionsHtml = `
                    <button class="btn-action" data-action="edit" data-id="${reservationId}" style="background:#e2e8f0; color:#334155;" title="Modifier ou ajouter des informations">✏️ Infos</button>
                `;
                }

                if (actionsPermises && estManuel) {
                    actionsHtml += `
                        <button class="btn-action btn-suppr" data-action="delete" data-id="${reservationId}">Débloquer</button>
                    `;
                } else if (actionsPermises && res.statut === 'confirmee' && peutEtreMasquee(res, aujourdhui)) {
                    actionsHtml += `
                        <button class="btn-action btn-suppr" data-action="hide" data-id="${reservationId}" title="Retirer de la vue (reste dans l'historique du client)">Masquer</button>
                    `;
                } else if (actionsPermises && res.statut === 'confirmee') {
                    actionsHtml += `
                        <button class="btn-action btn-refuser" data-action="refuse" data-id="${reservationId}">Annuler séjour</button>
                    `;
                } else if (actionsPermises && res.statut === 'attente-paiement') {
                    actionsHtml += `<small style="color:#b45309;">Paiement en cours…</small>`;
                } else if (actionsPermises && res.statut === 'annulee' && acomptePaye(res)) {
                    actionsHtml += `<small style="color:#b91c1c;">Acompte non remboursé</small>`;
                } else if (actionsPermises && res.statut === 'annulee') {
                    actionsHtml += `
                        <button class="btn-action btn-suppr" data-action="hide" data-id="${reservationId}" title="Retirer de la vue (reste dans l'historique du client)">Masquer</button>
                    `;
                } else if (actionsPermises && peutEtreMasquee(res, aujourdhui)) {
                    // Demande jamais traitée, dates passées, rien à rembourser
                    actionsHtml += `
                        <button class="btn-action btn-suppr" data-action="hide" data-id="${reservationId}" title="Retirer de la vue (reste dans l'historique du client)">Masquer</button>
                    `;
                } else if (actionsPermises) {
                    actionsHtml += `
                        <button class="btn-action btn-valider" data-action="validate" data-id="${reservationId}">Valider</button>
                        <button class="btn-action btn-refuser" data-action="refuse" data-id="${reservationId}">Refuser</button>
                    `;
                }

                let motifBloc = '';
                if (res.motifAnnulation) {
                    motifBloc = `
                        <div style="font-size: 0.75rem; color: #dc2626; margin-top: 4px; background: #fef2f2; padding: 4px 8px; border-radius: 4px;">
                            <strong>Motif :</strong> ${echapperHTML(res.motifAnnulation)}
                        </div>
                    `;
                }

                return `
                    <tr data-reservation-id="${reservationId}">
                        <td>${colonneClient}</td>
                        <td>
                            <span class="logement-tag">${logement}</span>
                        </td>
                        <td>
                            Du <strong>${dateArrivee}</strong><br>
                            au <strong>${dateDepart}</strong>
                            ${motifBloc}
                        </td>
                        <td style="font-size: 0.85rem; color: #475569; max-width: 220px;">
                            ${infosReservation.length ? infosReservation.join('') : '-'}
                        </td>
                        <td>${badgeHtml}</td>
                        <td>
                            <div class="action-group">
                                ${actionsHtml}
                            </div>
                        </td>
                    </tr>
                `;
            }).join('');
        }
    }

    // E. Clients (comptes + clients connus par leurs réservations)
    afficherClientsAdmin();
}

// Minuscules sans accents, pour une recherche tolérante (« Hélène » == « helene »)
function normaliserRecherche(texte) {
    return String(texte || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

// Fusionne les profils "users" (hors admin) et les clients issus des réservations, par e-mail :
// un client qui a réservé sans profil (ou avec une autre casse d'e-mail) apparaît une seule fois.
function listerClientsAdmin() {
    const clients = new Map();
    const comptes = Array.isArray(usersAdmin) ? usersAdmin : [];
    comptes
        .filter(u => u && typeof u === 'object' && u.role !== 'admin')
        .forEach(u => {
            const cle = cleClient(u);
            const nom = u.nomComplet || [u.prenom, u.nom].filter(Boolean).join(' ');
            clients.set(cle || `uid:${u.uid}`, {
                cle, nom, email: u.email || '', telephone: u.telephone || '',
                compte: true, dateInscription: u.createdAt || u.dateInscription || '', nbReservations: 0
            });
        });
    lireReservationsAdmin().forEach(r => {
        const cle = cleClient(r);
        if (!cle || r.source === 'manuel') return;
        let client = clients.get(cle);
        if (!client) {
            client = { cle, nom: '', email: r.email, telephone: '', compte: false, dateInscription: '', nbReservations: 0 };
            clients.set(cle, client);
        }
        client.nbReservations += 1;
        if (!client.nom && r.nom) client.nom = r.nom;
        if (!client.telephone && r.telephone) client.telephone = r.telephone;
    });
    return [...clients.values()].sort((a, b) =>
        String(b.dateInscription).localeCompare(String(a.dateInscription)) ||
        normaliserRecherche(a.nom).localeCompare(normaliserRecherche(b.nom)));
}

function afficherClientsAdmin() {
    const usersBody = document.getElementById('admin-users-body');
    if (!usersBody || !sessionAdminValidee) return;
    const champ = document.getElementById('recherche-client');
    const recherche = normaliserRecherche(champ && champ.value);
    const effacer = document.getElementById('btn-effacer-recherche');
    if (effacer) effacer.style.display = recherche ? 'inline-block' : 'none';

    const tous = listerClientsAdmin();
    // Chaque mot tapé doit figurer dans le nom ou l'e-mail (« dupont jean » trouve « Jean Dupont »)
    const mots = recherche.split(/\s+/).filter(Boolean);
    const clients = tous.filter(c => {
        const cible = normaliserRecherche(`${c.nom} ${c.email}`);
        return mots.every(mot => cible.includes(mot));
    });

    const compteur = document.getElementById('count-clients');
    if (compteur) compteur.textContent = recherche ? `${clients.length} / ${tous.length}` : String(tous.length);

    const avertissement = Array.isArray(usersAdmin) ? '' :
        '<tr><td colspan="6" style="text-align:center; padding: 12px; color:#b45309;">Comptes clients non chargés (vérifiez les règles Firestore) : seuls les clients issus des réservations sont listés.</td></tr>';

    if (clients.length === 0) {
        usersBody.innerHTML = avertissement + `<tr><td colspan="6" style="text-align:center; padding: 20px; color:#94a3b8;">${recherche ? 'Aucun client ne correspond à la recherche' : 'Aucun client'}</td></tr>`;
        return;
    }
    usersBody.innerHTML = avertissement + clients.map(c => {
        const dateValide = c.dateInscription && !Number.isNaN(new Date(c.dateInscription).getTime());
        const boutonHistorique = c.cle
            ? `<button class="btn-action" data-action="history" data-email="${echapperHTML(c.cle)}" style="background:#f1f5f9; color:#334155;" title="Toutes les réservations de ce client, y compris masquées">🗂️ Historique (${c.nbReservations})</button>`
            : '-';
        return `
        <tr>
            <td><strong>${echapperHTML(c.nom || '-')}</strong></td>
            <td>${echapperHTML(c.email || '-')}</td>
            <td>${c.compte ? '<span class="badge badge-valide">Client</span>' : '<span class="badge badge-attente" title="A réservé sans profil client enregistré">Sans compte</span>'}</td>
            <td>${estTelephoneValide(c.telephone) ? `<a href="tel:${echapperHTML(c.telephone)}">${echapperHTML(c.telephone)}</a>` : '-'}</td>
            <td>${dateValide ? echapperHTML(new Date(c.dateInscription).toLocaleDateString('fr-FR')) : '-'}</td>
            <td>${boutonHistorique}</td>
        </tr>`;
    }).join('');
}

function effacerRechercheClient() {
    const champ = document.getElementById('recherche-client');
    if (!champ) return;
    champ.value = '';
    afficherClientsAdmin();
    champ.focus();
}

// 4. BLOQUER DES DATES MANUELLEMENT (Airbnb, Téléphone, Travaux)
async function bloquerDatesManuel(e) {
    e.preventDefault();

    const logement = document.getElementById('blocage-logement').value;
    const dateArrivee = document.getElementById('blocage-arrivee').value;
    const dateDepart = document.getElementById('blocage-depart').value;
    const motif = document.getElementById('blocage-motif').value;
    const logementsAutorises = ["Domaine complet", "La Bergerie", "L'Écurie", "L'Étable", "Le Pigeonnier", "Le Grenier"];
    const motifsAutorises = Array.from(document.getElementById('blocage-motif').options, option => option.value);

    if (!logementsAutorises.includes(logement) || !motifsAutorises.includes(motif)) {
        alert('Le logement ou le motif sélectionné est invalide.');
        return;
    }

    if (!estDateISOValide(dateArrivee) || !estDateISOValide(dateDepart)) {
        alert("Veuillez renseigner deux dates valides.");
        return;
    }

    if (new Date(dateDepart) <= new Date(dateArrivee)) {
        alert("La date de départ doit être postérieure à la date d'arrivée.");
        return;
    }

    let reservations = lireReservationsAdmin();
    if (!reservations) return;

    const conflit = reservations.some(r => {
        if (r.statut === 'annulee') return false;

        const logementReservation = typeof r.logement === 'string' ? r.logement : '';
        const memeLogement = (logementReservation === logement) ||
                             logementReservation.includes('Domaine complet') ||
                             logement.includes('Domaine complet');

        if (!memeLogement) return false;
        return typeof r.dateArrivee === 'string' && typeof r.dateDepart === 'string' &&
            (dateArrivee < r.dateDepart && dateDepart > r.dateArrivee);
    });

    if (conflit) {
        const continuer = confirm("Attention : une réservation ou un blocage actif existe déjà sur ces dates. Voulez-vous forcer le blocage ?");
        if (!continuer) return;
    }

    try {
        const referenceBlocage = doc(collection(db, 'reservations'));
        const nouveauBlocage = {
            nom: `Bloqué (${motif})`,
            email: "proprietaire@gite-sailly.fr",
            telephone: "",
            logement: logement,
            dateArrivee: dateArrivee,
            dateDepart: dateDepart,
            message: `Créneau verrouillé manuellement : ${motif}`,
            statut: "confirmee",
            source: "manuel",
            dateCreation: new Date().toISOString()
        };

        const batch = writeBatch(db);
        batch.set(referenceBlocage, nouveauBlocage);
        batch.set(doc(db, COLLECTION_DISPONIBILITES, referenceBlocage.id), creneauPublic(nouveauBlocage));
        await batch.commit();
        reservationsAdmin.push({ ...nouveauBlocage, id: referenceBlocage.id });
    } catch (error) {
        console.error('Erreur lors de l’enregistrement du blocage Firestore:', error);
        alert('Impossible d’enregistrer ce blocage dans Firebase. Vérifiez votre connexion et les règles Firestore.');
        return;
    }

    document.getElementById('form-bloquer-dates').reset();
    if (!await chargerDonneesAdmin()) {
        alert('Le blocage a été enregistré dans Firebase, mais le calendrier n’a pas pu être actualisé. Rechargez la page.');
        return;
    }

    alert(`Période verrouillée du ${dateArrivee} au ${dateDepart} pour ${logement}. Le calendrier est actualisé.`);
}

// 5. VALIDATION SÉCURISÉE (ANTI-MISSCLICK) & REFUS GUIDÉ
async function demanderValidation(id) {
    const reservations = lireReservationsAdmin();
    if (!reservations) return;
    const res = reservations.find(r => r.id === id);
    if (!res) return;

    const messageConfirmation = 
        `Confirmer la réservation de ${res.nom} ?\n\n` +
        `🏠 Logement : ${res.logement || 'Domaine complet'}\n` +
        `📅 Dates : du ${res.dateArrivee} au ${res.dateDepart}\n\n` +
        `👉 Un courriel de confirmation avec consignes sera envoyé à ${res.email}.`;

    if (confirm(messageConfirmation)) {
        await executerChangementStatut(id, 'confirmee');
    }
}

async function demanderRefus(id) {
    const reservations = lireReservationsAdmin();
    if (!reservations) return;
    const res = reservations.find(r => r.id === id);
    if (!res) return;

    document.getElementById('refus-res-id').value = res.id;
    document.getElementById('refus-recap-text').textContent =
        `Demande de ${res.nom || ''} pour ${res.logement || 'Domaine complet'} (du ${res.dateArrivee || ''} au ${res.dateDepart || ''}).`;

    const select = document.getElementById('refus-select-motif');
    select.selectedIndex = 0;
    // Demande envoyée par le client depuis son espace : motif correspondant présélectionné
    if (res.demandeAnnulation) select.value = 'Annulation à la demande du client';
    document.getElementById('refus-message-client').value = select.value;

    const blocAcompte = document.getElementById('refus-bloc-acompte');
    const casePaye = acomptePaye(res);
    blocAcompte.style.display = casePaye ? 'block' : 'none';
    document.getElementById('refus-rembourser').checked = true;
    if (casePaye) {
        const centimes = res.paiement.montantPayeCentimes ?? res.paiement.montantAcompteCentimes;
        document.getElementById('refus-montant-acompte').textContent =
            Number.isFinite(centimes) ? `${(centimes / 100).toLocaleString('fr-FR')} €` : 'montant payé';
    }

    document.getElementById('modal-refus-reservation').style.display = 'flex';
}

function changerMotifPredefini(valeur) {
    const textarea = document.getElementById('refus-message-client');
    if (valeur === 'autre') {
        textarea.value = '';
        textarea.focus();
    } else {
        textarea.value = valeur;
    }
}

function fermerModalRefus() {
    document.getElementById('modal-refus-reservation').style.display = 'none';
}

async function confirmerRefusReservation(e) {
    e.preventDefault();
    const id = document.getElementById('refus-res-id').value;
    const motif = document.getElementById('refus-message-client').value.trim();

    if (!motif || motif.length > 500 || contientContenuDangereux(motif)) {
        alert("Veuillez saisir un motif valide (500 caractères maximum, sans balisage HTML).");
        return;
    }

    const reservation = lireReservationsAdmin().find(r => r.id === id);
    if (!reservation) return;
    let montantRembourseCentimes = null;
    const boutonConfirmer = e.target.querySelector('[type="submit"]');
    if (boutonConfirmer) boutonConfirmer.disabled = true;
    try {
        if (acomptePaye(reservation)) {
            // Remboursement Stripe puis annulation, côté serveur : les règles Firestore
            // interdisent d'annuler depuis le navigateur une demande dont l'acompte est payé
            const rembourser = document.getElementById('refus-rembourser').checked;
            const resultat = await appelerFonctionAdmin('rembourser-reservation', { reservationId: id, motif, rembourser });
            montantRembourseCentimes = rembourser ? resultat.montantRembourseCentimes : null;
        } else {
            const batch = writeBatch(db);
            batch.update(doc(db, 'reservations', id), {
                statut: 'annulee',
                motifAnnulation: motif
            });
            batch.set(doc(db, COLLECTION_DISPONIBILITES, id), creneauPublic({ ...reservation, statut: 'annulee' }));
            await batch.commit();
        }
    } catch (error) {
        console.error('Erreur lors de l’annulation :', error);
        alert(error.message || 'Impossible d’enregistrer l’annulation. Veuillez réessayer.');
        return;
    } finally {
        if (boutonConfirmer) boutonConfirmer.disabled = false;
    }
    fermerModalRefus();
    if (Number.isFinite(montantRembourseCentimes)) {
        alert(`Acompte de ${(montantRembourseCentimes / 100).toLocaleString('fr-FR')} € remboursé. Le client le reçoit sous 5 à 10 jours ouvrés.`);
    }
    await chargerDonneesAdmin();

    // Envoi de l'e-mail explicatif au client s'il s'agit d'une vraie réservation client
    if (reservation.source !== 'manuel' && reservation.email) {
        const email = await notifierClient(id, 'refus');
        alert(email
            ? `Réservation annulée. Un courriel explicatif a été envoyé à ${email}.`
            : "La réservation a été annulée dans le système, mais l'envoi du mail au client a échoué.");
    } else {
        alert("La réservation a bien été annulée et le motif consigné.");
    }
}

async function executerChangementStatut(id, nouveauStatut) {
    const reservation = lireReservationsAdmin().find(res => res.id === id);
    if (!reservation) return;
    if (reservation.statut === 'attente-paiement') {
        alert('Le client n’a pas encore payé son acompte : cette demande ne peut pas être validée.');
        return;
    }
    try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'reservations', id), { statut: nouveauStatut });
        batch.set(doc(db, COLLECTION_DISPONIBILITES, id), creneauPublic({ ...reservation, statut: nouveauStatut }));
        await batch.commit();
    } catch (error) {
        console.error('Erreur lors de la mise à jour du statut Firestore:', error);
        alert('Impossible d’enregistrer ce changement dans Firebase. Veuillez réessayer.');
        return;
    }
    await chargerDonneesAdmin();

    if (nouveauStatut === 'confirmee' && reservation.source !== 'manuel') {
        const email = await notifierClient(id, 'confirmation');
        alert(email
            ? `✅ Réservation validée et e-mail envoyé à ${email}.`
            : "Réservation validée, mais échec lors de l'envoi de l'e-mail.");
    }
}

// 6. MODALE D'ÉDITION DES DÉTAILS DU SÉJOUR
function ouvrirModalEdition(id) {
    const reservations = lireReservationsAdmin();
    if (!reservations) return;
    const res = reservations.find(r => r.id === id);
    if (!res) return;

    document.getElementById('edit-res-id').value = res.id;
    document.getElementById('edit-res-nom').value = res.nom || '';
    document.getElementById('edit-res-tel').value = res.telephone || '';
    document.getElementById('edit-res-email').value = (res.email && res.email !== 'proprietaire@gite-sailly.fr') ? res.email : '';
    document.getElementById('edit-res-notes').value = res.message || '';

    document.getElementById('modal-edit-reservation').style.display = 'flex';
}

function fermerModalEdition() {
    document.getElementById('modal-edit-reservation').style.display = 'none';
}

async function sauvegarderDetailsEdition(e) {
    e.preventDefault();
    const id = document.getElementById('edit-res-id').value;
    const nom = document.getElementById('edit-res-nom').value.trim();
    const tel = document.getElementById('edit-res-tel').value.trim();
    const email = document.getElementById('edit-res-email').value.trim();
    const notes = document.getElementById('edit-res-notes').value.trim();

    if (nom.length > 100 || contientContenuDangereux(nom) ||
        (tel && (!estTelephoneValide(tel) || tel.length > 25)) ||
        (email && !estEmailValide(email)) ||
        notes.length > 1000 || contientContenuDangereux(notes)) {
        alert('Vérifiez les informations : nom (100), téléphone valide, e-mail valide et notes (1 000 caractères maximum, sans balisage HTML).');
        return;
    }

    const reservation = lireReservationsAdmin().find(r => r.id === id);
    if (!reservation) return;
    const reservationModifiee = {
        ...reservation,
        nom: nom || reservation.nom,
        telephone: tel,
        email: email || reservation.email,
        message: notes
    };

    try {
        await enregistrerReservationFirestore(reservationModifiee);
    } catch (error) {
        console.error('Erreur lors de la modification de la réservation Firestore:', error);
        alert('Impossible d’enregistrer les modifications dans Firebase. Veuillez réessayer.');
        return;
    }
    fermerModalEdition();
    await chargerDonneesAdmin();
}

// 7. SUPPRESSION D'UNE ENTRÉE (Déblocage ou retrait du tableau)
async function supprimerReservation(id) {
    const reservationASupprimer = lireReservationsAdmin().find(r => r.id === id);
    if (reservationASupprimer && acomptePaye(reservationASupprimer)) {
        alert('Cette réservation a un acompte payé : utilisez « Refuser » pour le rembourser avant de la supprimer.');
        return;
    }
    if (!confirm("Voulez-vous retirer définitivement cette entrée ?")) return;
    try {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'reservations', id));
        batch.delete(doc(db, COLLECTION_DISPONIBILITES, id));
        await batch.commit();
        reservationsAdmin = reservationsAdmin.filter(reservation => reservation.id !== id);
        await chargerDonneesAdmin();
    } catch (error) {
        console.error('Erreur lors de la suppression Firestore:', error);
        alert('Impossible de supprimer cette entrée dans Firebase. Veuillez réessayer.');
    }
}

// 7 bis. MASQUAGE D'AFFICHAGE ET HISTORIQUE CLIENT
function badgeStatutAdmin(res) {
    let badge;
    if (res.statut === 'confirmee') {
        badge = `<span class="badge badge-valide">${res.source === 'manuel' ? '● Bloqué' : '● Validée'}</span>`;
    } else if (res.statut === 'annulee') {
        badge = `<span class="badge badge-annule">● Annulée</span>`;
    } else if (res.statut === 'attente-paiement') {
        badge = `<span class="badge badge-attente">● Paiement en cours</span>`;
    } else {
        badge = `<span class="badge badge-attente">● À traiter</span>`;
    }
    if (res.demandeAnnulation && res.statut !== 'annulee') {
        const le = typeof res.demandeAnnulation.demandeLe === 'string' ? res.demandeAnnulation.demandeLe.slice(0, 10) : '';
        badge += `<br><span class="badge badge-attente" style="margin-top:4px; background:#fff7ed; color:#c2410c;" title="Demande envoyée par le client depuis son espace">⚠ Annulation demandée${estDateISOValide(le) ? ` le ${echapperHTML(le)}` : ''}</span>`;
    }
    return badge;
}

async function changerMasquage(id, masquer) {
    const res = lireReservationsAdmin().find(r => r.id === id);
    if (!res) return;
    if (masquer && !peutEtreMasquee(res, dateDuJourLocale())) {
        alert('Seuls les dossiers clos peuvent être masqués : séjours terminés, réservations annulées ou refusées, sans acompte restant à rembourser.');
        return;
    }
    if (masquer && !confirm("Masquer cette réservation des listes ?\nElle reste enregistrée et visible dans l'historique du client.")) return;
    try {
        await updateDoc(doc(db, 'reservations', id), { masqueeAdmin: masquer });
        res.masqueeAdmin = masquer;
        // Rendu immédiat depuis l'état local : listes et compteurs à jour sans rechargement
        afficherDonneesAdmin(lireReservationsAdmin());
        // Garder l'historique ouvert à jour après un « Réafficher »
        if (!masquer) ouvrirHistoriqueClient(cleClient(res));
    } catch (error) {
        console.error('Erreur de masquage :', error);
        alert("Impossible de modifier l'affichage de cette réservation.");
    }
}

// Toutes les réservations du client (même e-mail, casse ignorée), masquées comprises, plus récentes d'abord
function ouvrirHistoriqueClient(cle) {
    if (typeof cle !== 'string' || !cle) return;
    const client = listerClientsAdmin().find(c => c.cle === cle);
    const sejours = lireReservationsAdmin()
        .filter(r => cleClient(r) === cle)
        .sort((a, b) => String(b.dateArrivee).localeCompare(String(a.dateArrivee)));

    document.getElementById('historique-client-titre').textContent =
        `${(client && client.nom) || 'Client'} — ${cle} (${sejours.length} réservation${sejours.length > 1 ? 's' : ''})`;
    document.getElementById('historique-client-contenu').innerHTML = sejours.length === 0
        ? '<p style="color:#94a3b8; text-align:center; margin: 20px 0;">Aucune réservation pour ce client.</p>'
        : sejours.map(r => {
        const infos = r.source === 'manuel' ? [] : construireInfosReservation(r).lignes;
        return `
            <div style="border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; ${estMasquee(r) ? 'background:#f8fafc;' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                    <div>
                        <span class="logement-tag">${echapperHTML(r.logement || 'Domaine complet')}</span>
                        <div style="margin-top:6px; font-size:0.88rem;">Du <strong>${echapperHTML(r.dateArrivee || '?')}</strong> au <strong>${echapperHTML(r.dateDepart || '?')}</strong></div>
                    </div>
                    <div style="text-align:right;">
                        ${badgeStatutAdmin(r)}
                        ${estMasquee(r) ? `<br><small style="color:#64748b;">Masquée des listes</small>
                            <br><button class="btn-action" data-action="unhide" data-id="${echapperHTML(r.id)}" style="background:#e2e8f0; color:#334155; margin-top:4px;">Réafficher</button>` : ''}
                    </div>
                </div>
                ${infos.length ? `<div style="font-size:0.8rem; color:#475569; margin-top:8px;">${infos.join('')}</div>` : ''}
                ${r.motifAnnulation ? `<div style="font-size:0.75rem; color:#dc2626; margin-top:6px;"><strong>Motif :</strong> ${echapperHTML(r.motifAnnulation)}</div>` : ''}
            </div>
        `;
    }).join('');
    document.getElementById('modal-historique-client').style.display = 'flex';
}

function fermerHistoriqueClient() {
    document.getElementById('modal-historique-client').style.display = 'none';
}

// 8. E-MAILS AU CLIENT (fonction serveur notifier-client : contenu relu dans Firestore)

async function notifierClient(reservationId, type) {
    try {
        const { email } = await appelerFonctionAdmin('notifier-client', { reservationId, type });
        return email;
    } catch (error) {
        console.error('Erreur envoi e-mail client :', error);
        return null;
    }
}

Object.assign(window, {
    afficherBandeauxPlanning,
    tentativeConnexionAdmin,
    deconnecterAdmin,
    bloquerDatesManuel,
    changerOngletStatut,
    chargerDonneesAdmin,
    fermerModalEdition,
    sauvegarderDetailsEdition,
    fermerModalRefus,
    confirmerRefusReservation,
    changerMotifPredefini,
    fermerHistoriqueClient,
    effacerRechercheClient
});