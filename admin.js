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
    writeBatch
} from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

// L'accès admin repose UNIQUEMENT sur Firebase Auth + users/{uid}.role === "admin".
// Aucune donnée d'identification n'est stockée dans le code. La vraie protection est
// assurée côté serveur par les règles Firestore (voir firestore.rules).
const COLLECTION_DISPONIBILITES = 'disponibilites';

let statutFiltreActif = 'en-attente';
let sessionAdminValidee = false;
let usersAdmin = [];
let dernierEnvoiEmailAdmin = 0;
const DELAI_ENTRE_EMAILS_ADMIN = 5000;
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
            }
        });
    }
    verifierSessionAdmin();
});

function lireReservationsAdmin() {
    return reservationsAdmin;
}

// 1. GESTION DE SESSION (Firebase Auth + rôle Firestore, rien en localStorage)
async function estCompteAdmin(user) {
    if (!user) return false;
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    return userSnap.exists() && userSnap.data().role === 'admin';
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
            if (await estCompteAdmin(user)) {
                if (!sessionAdminValidee) {
                    sessionAdminValidee = true;
                    afficherOverlayConnexion(false);
                    await chargerDonneesAdmin({ synchroniser: true });
                }
            } else {
                sessionAdminValidee = false;
                viderTableauxAdmin();
                afficherOverlayConnexion(true);
            }
        } catch (error) {
            console.error('Impossible de vérifier le rôle administrateur :', error);
            sessionAdminValidee = false;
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
        if (!await estCompteAdmin(userCredential.user)) {
            await signOut(auth);
            errorMsg.textContent = "Accès refusé : ce compte n'est pas administrateur.";
            errorMsg.style.display = 'block';
        }
        // Si le compte est admin, onAuthStateChanged masque l'overlay et charge les données.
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
function changerOngletStatut(nouveauStatut) {
    if (!['en-attente', 'confirmee', 'annulee', 'tous'].includes(nouveauStatut)) return;
    statutFiltreActif = nouveauStatut;
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.status === nouveauStatut);
    });
    chargerDonneesAdmin();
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

    // A. Compteurs d'onglets
    const nbAttente = reservations.filter(r => r.statut === 'en-attente').length;
    const nbValidees = reservations.filter(r => r.statut === 'confirmee').length;
    const nbAnnulees = reservations.filter(r => r.statut === 'annulee').length;

    const elAtt = document.getElementById('count-attente');
    const elVal = document.getElementById('count-validees');
    const elAnn = document.getElementById('count-annulees');
    const elAll = document.getElementById('count-toutes');

    if (elAtt) elAtt.textContent = nbAttente;
    if (elVal) elVal.textContent = nbValidees;
    if (elAnn) elAnn.textContent = nbAnnulees;
    if (elAll) elAll.textContent = reservations.length;

    // B. Filtrage
    const filtreLogement = (document.getElementById('filtre-table-logement') || {}).value || 'tous';
    let listeFiltree = [...reservations];

    if (statutFiltreActif !== 'tous') {
        listeFiltree = listeFiltree.filter(r => r.statut === statutFiltreActif);
    }

    if (filtreLogement !== 'tous') {
        listeFiltree = listeFiltree.filter(r =>
            typeof r.logement === 'string' && r.logement.includes(filtreLogement)
        );
    }

    // C. Tri par date d'arrivée
    listeFiltree.sort((a, b) => new Date(a.dateArrivee) - new Date(b.dateArrivee));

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

                // Badge Statut
                let badgeHtml = '';
                if (res.statut === 'confirmee') {
                    badgeHtml = `<span class="badge badge-valide">${estManuel ? '● Bloqué' : '● Validée'}</span>`;
                } else if (res.statut === 'annulee') {
                    badgeHtml = `<span class="badge badge-annule">● Annulée</span>`;
                } else {
                    badgeHtml = `<span class="badge badge-attente">● À traiter</span>`;
                }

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
                        <button class="btn-action btn-suppr" data-action="delete" data-id="${reservationId}">Retirer</button>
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
                    <tr>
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

    // E. Utilisateurs enregistrés (collection Firestore "users")
    const usersBody = document.getElementById('admin-users-body');
    if (usersBody) {
        if (!Array.isArray(usersAdmin)) {
            usersBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 20px; color:#94a3b8;">Impossible de charger les clients (vérifiez les règles Firestore).</td></tr>';
            return;
        }
        const clients = usersAdmin
            .filter(u => u && typeof u === 'object' && u.role !== 'admin')
            .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        if (clients.length === 0) {
            usersBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 20px; color:#94a3b8;">Aucun utilisateur inscrit</td></tr>';
        } else {
            usersBody.innerHTML = clients.map(u => {
                const nomComplet = u.nomComplet || [u.prenom, u.nom].filter(Boolean).join(' ') || '-';
                const dateInscription = u.createdAt || u.dateInscription;
                const dateValide = dateInscription && !Number.isNaN(new Date(dateInscription).getTime());
                return `
                <tr>
                    <td><strong>${echapperHTML(nomComplet)}</strong></td>
                    <td>${echapperHTML(u.email || '')}</td>
                    <td><span class="badge badge-valide">Client</span></td>
                    <td>${estTelephoneValide(u.telephone || '') ? `<a href="tel:${echapperHTML(u.telephone)}">${echapperHTML(u.telephone)}</a>` : '-'}</td>
                    <td>${dateValide ? echapperHTML(new Date(dateInscription).toLocaleDateString('fr-FR')) : '-'}</td>
                </tr>`;
            }).join('');
        }
    }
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
    const reservationRefusee = {
        ...reservation,
        statut: 'annulee',
        motifAnnulation: motif,
        montantRembourseCentimes
    };
    await chargerDonneesAdmin();

    // Envoi de l'e-mail explicatif au client s'il s'agit d'une vraie réservation client
    if (reservationRefusee && reservationRefusee.source !== 'manuel' && reservationRefusee.email) {
        envoyerEmailRefusClient(reservationRefusee, motif);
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

    const reservationConcernee = { ...reservation, statut: nouveauStatut };
    if (nouveauStatut === 'confirmee' && reservationConcernee && reservationConcernee.source !== 'manuel') {
        envoyerEmailConfirmationClient(reservationConcernee);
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

// 8. ENVOI COURRIELS VIA EMAILJS (UTILISATION DU TEMPLATE CLIENT template_8ng5jpb)

function envoyerEmailJSAdmin(templateParams) {
    if (!window.emailjs || typeof window.emailjs.send !== 'function') {
        return Promise.reject(new Error('Le SDK EmailJS est indisponible.'));
    }
    if (!templateParams || !estEmailValide(templateParams.email_destinataire)) {
        return Promise.reject(new Error('Adresse e-mail destinataire invalide.'));
    }
    const valeurs = Object.values(templateParams);
    if (valeurs.some(valeur =>
        typeof valeur !== 'string' ||
        valeur.length > 2000 ||
        contientContenuDangereux(valeur)
    )) {
        return Promise.reject(new Error('Les données destinées au modèle EmailJS sont invalides.'));
    }
    if (Date.now() - dernierEnvoiEmailAdmin < DELAI_ENTRE_EMAILS_ADMIN) {
        return Promise.reject(new Error('Veuillez patienter avant le prochain envoi.'));
    }

    dernierEnvoiEmailAdmin = Date.now();
    return window.emailjs.send('service_p3hgn5k', 'template_8ng5jpb', templateParams);
}

// A. Validation du séjour
function envoyerEmailConfirmationClient(res) {
    if (!res || !estEmailValide(res.email) ||
        typeof res.nom !== 'string' || res.nom.length > 100 || contientContenuDangereux(res.nom) ||
        typeof res.logement !== 'string' || res.logement.length > 100 || contientContenuDangereux(res.logement) ||
        !estDateISOValide(res.dateArrivee) || !estDateISOValide(res.dateDepart)) {
        alert('Impossible d’envoyer la confirmation : les données de réservation sont invalides.');
        return;
    }

    const detailsArrivee = `Votre demande pour le logement "${res.logement || 'Domaine complet'}" du ${res.dateArrivee} au ${res.dateDepart} est validée ! Arrivée à partir de 17h00, départ avant 10h00, au 2 rue Saint-Jean, 62111 Sailly-au-Bois. Les clés vous seront remises par le propriétaire à votre arrivée. Stationnement gratuit dans la cour.`;
    const detailsComplementaires = construireDetailsEmail(res);

    const templateParams = {
        email_destinataire: res.email,
        sujet: "Confirmation de votre séjour — Une étape à Sailly-Au-Bois 🌿",
        to_name: res.nom || "Client",
        message_intro: detailsArrivee,
        details_complementaires: detailsComplementaires,
        action_button_text: "Consulter mon espace client",
        action_link: `${window.location.origin}/mon-compte.html`,
        message_outro: "Pour toute question ou demande particulière avant votre arrivée, n'hésitez pas à nous contacter."
    };

    envoyerEmailJSAdmin(templateParams)
        .then(() => {
            alert(`✅ Réservation validée et e-mail envoyé à ${res.email}.`);
        })
        .catch(err => {
            console.error("Erreur EmailJS :", err);
            alert("Réservation validée, mais échec lors de l'envoi de l'e-mail.");
        });
}

// Récapitulatif texte (variable EmailJS details_complementaires), jamais "undefined"
function construireDetailsEmail(res) {
    const infos = typeof window.extraireInfosTarifaires === 'function' ? window.extraireInfosTarifaires(res) : {};
    const euros = montant => `${Number(montant).toLocaleString('fr-FR')} €`;
    return [
        `Hébergement : ${res.logement || 'Domaine complet'}`,
        `Dates : du ${res.dateArrivee} au ${res.dateDepart}${infos.nuits ? ` (${infos.nuits} nuit${infos.nuits > 1 ? 's' : ''})` : ''}`,
        infos.nbPersonnes ? `Nombre de personnes : ${infos.nbPersonnes}` : '',
        'Linge de lit : inclus',
        infos.optionServiettes === true || infos.optionServiettes === false
            ? `Serviettes : ${infos.optionServiettes ? `Oui${infos.prixServiettes !== null ? ` (+${euros(infos.prixServiettes)})` : ''}` : 'Non'}`
            : '',
        infos.prixTotal !== null && infos.prixTotal !== undefined ? `Montant total estimé : ${euros(infos.prixTotal)}` : ''
    ].filter(Boolean).join('\n');
}

// B. Refus ou annulation du séjour par l'hôte
function envoyerEmailRefusClient(res, motif) {
    if (!res || !estEmailValide(res.email) ||
        typeof res.nom !== 'string' || res.nom.length > 100 || contientContenuDangereux(res.nom) ||
        typeof motif !== 'string' || !motif || motif.length > 500 || contientContenuDangereux(motif) ||
        typeof res.logement !== 'string' || res.logement.length > 100 || contientContenuDangereux(res.logement) ||
        !estDateISOValide(res.dateArrivee) || !estDateISOValide(res.dateDepart)) {
        alert('Impossible d’envoyer le message : les données de réservation ou le motif sont invalides.');
        return;
    }

    const mentionRemboursement = Number.isFinite(res.montantRembourseCentimes) && res.montantRembourseCentimes > 0
        ? `\n\nVotre acompte de ${(res.montantRembourseCentimes / 100).toLocaleString('fr-FR')} € vous est intégralement remboursé sur la carte utilisée pour le paiement (délai habituel : 5 à 10 jours ouvrés).`
        : '';
    const messageRefus = `Nous ne pouvons malheureusement pas donner une suite favorable à votre demande de réservation pour "${res.logement || 'Domaine complet'}" aux dates du ${res.dateArrivee} au ${res.dateDepart}.\n\nMotif communiqué par l'hôte : « ${motif} »${mentionRemboursement}`;

    const templateParams = {
        email_destinataire: res.email,
        sujet: "Information concernant votre réservation — Une étape à Sailly-Au-Bois",
        to_name: res.nom || "Client",
        message_intro: messageRefus,
        details_complementaires: construireDetailsEmail(res),
        action_button_text: "Choisir d'autres dates",
        action_link: `${window.location.origin}/index.html#reserver`,
        message_outro: "Nous restons à votre entière disposition pour tout autre séjour ou renseignement."
    };

    envoyerEmailJSAdmin(templateParams)
        .then(() => {
            alert(`Réservation annulée. Un courriel explicatif a été envoyé à ${res.email}.`);
        })
        .catch(err => {
            console.error("Erreur EmailJS :", err);
            alert("La réservation a été annulée dans le système, mais l'envoi du mail au client a échoué.");
        });
}

Object.assign(window, {
    tentativeConnexionAdmin,
    deconnecterAdmin,
    bloquerDatesManuel,
    changerOngletStatut,
    chargerDonneesAdmin,
    fermerModalEdition,
    sauvegarderDetailsEdition,
    fermerModalRefus,
    confirmerRefusReservation,
    changerMotifPredefini
});