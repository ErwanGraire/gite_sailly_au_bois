let filtreActifClient = 'validees';

// Les règles Firestore lisent email_verified dans le JETON, pas dans l'objet utilisateur.
// Après un clic sur le lien de vérification (autre onglet, reset-password.html…), l'objet
// peut indiquer emailVerified = true alors que le jeton en cache dit encore false :
// la requête sur "reservations" serait alors refusée (permission-denied). On les réaligne.
async function synchroniserJetonVerification(utilisateur) {
    if (!utilisateur.emailVerified) await utilisateur.reload();
    if (!utilisateur.emailVerified) return;
    const jeton = await utilisateur.getIdTokenResult();
    if (jeton.claims.email_verified !== true) await utilisateur.getIdToken(true);
}

// Demande d'annulation : envoyée au propriétaire (fonction demander-annulation), qui la traite
// et rembourse le cas échéant (CGV art. 7). Règle de délai partagée : tarifs.js.
const STYLE_MENTION = 'color: #5b6066; font-size: 0.8rem; font-style: italic;';

function dateFr(dateISO) {
    const [a, m, j] = String(dateISO).split('-');
    return `${j}/${m}/${a}`;
}

// Départ strictement avant aujourd'hui : un départ le jour même n'est pas encore passé.
// Une date absente ou invalide laisse la réservation dans l'onglet de son statut.
function sejourPasse(res, aujourdhui) {
    return estDateISOValide(res.dateDepart) && res.dateDepart < aujourdhui;
}

// Zone "annulation" d'une carte séjour : bouton, ou mention expliquant pourquoi il est absent.
// Rendu uniquement : le serveur applique la même règle et refuse toute demande hors délai.
function zoneAnnulationClient(res, reservationIdPourClic, aujourdhui) {
    if (res.demandeAnnulation) {
        const le = typeof res.demandeAnnulation.demandeLe === 'string' ? res.demandeAnnulation.demandeLe.slice(0, 10) : '';
        return `<span style="color: #b45309; font-size: 0.8rem; font-weight: 600;">Annulation demandée${estDateISOValide(le) ? ` le ${dateFr(le)}` : ''} — en cours de traitement</span>`;
    }
    const politique = window.politiqueAnnulationClient(res, aujourdhui);
    if (politique.autorisee) {
        const echeance = politique.dateLimite
            ? `<small style="color: #64748b; font-size: 0.78rem;">Annulation possible jusqu'au ${dateFr(politique.dateLimite)} inclus (7 jours avant l'arrivée)</small>`
            : '';
        return `${echeance}<button class="btn-action btn-annuler" onclick="demanderAnnulation('${reservationIdPourClic}')">Demander une annulation</button>`;
    }
    switch (politique.raison) {
        case 'sejour-commence':
            return `<span style="${STYLE_MENTION}">Séjour en cours ou terminé — annulation indisponible</span>`;
        case 'delai-depasse':
            return `<span style="${STYLE_MENTION}">Délai d'annulation dépassé (jusqu'au ${dateFr(politique.dateLimite)}, 7 jours avant l'arrivée)</span>`;
        case 'date-inconnue':
            return `<a class="btn-action btn-annuler" href="contact.html">Contacter le propriétaire</a>`;
        default:
            return '';
    }
}

let demandeAnnulationEnCours = false;
async function demanderAnnulation(reservationId) {
    if (demandeAnnulationEnCours || typeof reservationId !== 'string' || !reservationId) return;
    if (!confirm("Envoyer une demande d'annulation au propriétaire ?\nIl vous recontactera pour la traiter (remboursement selon les conditions générales de vente).")) return;
    const utilisateur = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!utilisateur) {
        alert('Votre session a expiré. Veuillez vous reconnecter.');
        return;
    }
    demandeAnnulationEnCours = true;
    try {
        const jeton = await utilisateur.getIdToken();
        const reponse = await fetch('/.netlify/functions/demander-annulation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` },
            body: JSON.stringify({ reservationId })
        });
        const resultat = await reponse.json().catch(() => ({}));
        if (!reponse.ok) throw new Error(resultat.erreur || `Erreur serveur (${reponse.status}).`);
        alert("Votre demande d'annulation a été transmise au propriétaire.");
    } catch (error) {
        alert(error.message || "Impossible d'envoyer la demande. Veuillez réessayer.");
    } finally {
        demandeAnnulationEnCours = false;
        await chargerProfilEtReservations();
    }
}

document.addEventListener('DOMContentLoaded', function() {
    afficherRetourPaiement();
    window.firebaseAuthReady.then(() => {
        chargerProfilEtReservations();
        const uploadInput = document.getElementById('upload-photo');
        if (uploadInput) uploadInput.addEventListener('change', gererChangementPhoto);
    }).catch(error => {
        console.error('Impossible de charger la session du compte:', error);
        alert('Impossible de vérifier votre session. Veuillez réessayer.');
    });
});

// Retour de Stripe (?paiement=ok) : le webhook enregistre le paiement en quelques secondes
function afficherRetourPaiement() {
    const parametres = new URLSearchParams(window.location.search);
    if (parametres.get('paiement') !== 'ok') return;
    window.history.replaceState(null, '', window.location.pathname);
    filtreActifClient = 'attente';
    document.querySelectorAll('.client-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'attente'));
    const conteneur = document.getElementById('reservations-list');
    const bandeau = document.createElement('div');
    bandeau.setAttribute('role', 'status');
    bandeau.style.cssText = 'margin-bottom:16px; padding:14px 16px; border-radius:12px; background:#f2f6ed; border-left:3px solid #6a7f4e; color:#2f3439; font-weight:600;';
    bandeau.textContent = '✅ Acompte payé, merci ! Votre demande est transmise au propriétaire, qui vous répondra par e-mail. ' +
        'En cas de refus, l’acompte vous sera intégralement remboursé.';
    if (conteneur && conteneur.parentElement) conteneur.parentElement.insertBefore(bandeau, conteneur);
    // Laisse au webhook Stripe le temps d'enregistrer le paiement, puis rafraîchit la liste
    setTimeout(() => chargerProfilEtReservations(), 4000);
}

function recupererEmailActif() {
    const utilisateur = obtenirUtilisateurConnecte();
    const email = utilisateur && utilisateur.email;
    return typeof email === 'string' && estEmailValide(email) ? email.trim().toLowerCase() : null;
}

function changerFiltreClient(onglet) {
    filtreActifClient = onglet;
    document.querySelectorAll('.client-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.tab === onglet);
    });
    chargerProfilEtReservations();
}

// 1. CHARGEMENT DU PROFIL ET DES SÉJOURS ORGANISÉS
async function chargerProfilEtReservations() {
    try {
        await window.firebaseAuthReady;
    } catch (error) {
        console.error('Impossible de vérifier la session Firebase:', error);
        alert('Impossible de charger votre compte. Veuillez réessayer.');
        return;
    }

    const utilisateurFirebase = window.firebaseAuth.currentUser;
    const emailConnecte = recupererEmailActif();
    if (!emailConnecte || !utilisateurFirebase) {
        window.location.href = 'auth.html';
        return;
    }

    let profil = {};
    let mesReservations = [];
    let db;
    let firestoreSdk;
    try {
        await synchroniserJetonVerification(utilisateurFirebase);
        [{ db }, firestoreSdk] = await Promise.all([
            import('./firebase-config.js'),
            import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js')
        ]);
    } catch (error) {
        console.error('Initialisation Firebase impossible :', error);
        alert('Impossible de joindre le service. Vérifiez votre connexion et réessayez.');
        return;
    }

    // 1. Profil (users/{uid}) — règle : lecture de son propre document
    try {
        const profilSnapshot = await firestoreSdk.getDoc(firestoreSdk.doc(db, 'users', utilisateurFirebase.uid));
        if (profilSnapshot.exists()) profil = profilSnapshot.data();
    } catch (error) {
        console.error(`Lecture du profil users/${utilisateurFirebase.uid} refusée ou impossible :`, error);
        alert('Impossible de charger votre profil. Veuillez réessayer.');
        // On continue : les réservations peuvent tout de même s'afficher
    }

    // 2. Réservations — règle : e-mail vérifié (jeton) ET resource.data.email == e-mail du jeton
    if (utilisateurFirebase.emailVerified) {
        try {
            const reservationsSnapshot = await firestoreSdk.getDocs(firestoreSdk.query(
                firestoreSdk.collection(db, 'reservations'),
                // E-mail Firebase Auth exact : la règle Firestore compare à request.auth.token.email
                firestoreSdk.where('email', '==', utilisateurFirebase.email)
            ));
            mesReservations = reservationsSnapshot.docs.map(reservationDoc => ({
                ...reservationDoc.data(),
                id: reservationDoc.id
            }));
        } catch (error) {
            console.error(`Requête reservations where email == ${utilisateurFirebase.email} refusée ou impossible :`, error);
            alert('Impossible de charger vos réservations. Veuillez réessayer dans quelques instants.');
        }
    }
    const utilisateur = {
        ...profil,
        nom: profil.nomComplet || [profil.prenom, profil.nom].filter(Boolean).join(' '),
        email: utilisateurFirebase.email,
        emailVerified: utilisateurFirebase.emailVerified
    };
    window.actualiserProfilFirebase(utilisateur);

    // Profil
    const inputNom = document.getElementById('edit-nom');
    const inputTel = document.getElementById('edit-tel');
    const textEmail = document.getElementById('user-email');
    const badgeStatut = document.getElementById('status-badge');
    const zoneVerification = document.getElementById('verification-zone');
    const avatar = document.getElementById('user-avatar');

    if (textEmail) textEmail.textContent = emailConnecte;

    if (utilisateur) {
        if (inputNom)         inputNom.value = typeof utilisateur.nom === 'string' ? utilisateur.nom : '';
        if (inputTel) {
            inputTel.value = (typeof utilisateur.telephone === 'string' && !utilisateur.telephone.includes('@')) ? utilisateur.telephone : '';
        }
        if (avatar) {
            if (typeof utilisateur.photo === 'string' &&
                utilisateur.photo.length <= 1400000 &&
                /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(utilisateur.photo)) {
                const image = document.createElement('img');
                image.src = utilisateur.photo;
                image.style.cssText = 'width:100%; height:100%; border-radius:50%; object-fit:cover;';
                image.alt = 'Avatar';
                avatar.replaceChildren(image);
            } else {
                avatar.textContent = (typeof utilisateur.nom === 'string' && utilisateur.nom ? utilisateur.nom : 'U').charAt(0).toUpperCase();
            }
        }
        if (badgeStatut) {
            if (utilisateur.emailVerified) {
                badgeStatut.innerHTML = '<span class="badge badge-valide">Vérifié</span>';
                if (zoneVerification) zoneVerification.style.display = 'none';
            } else {
                badgeStatut.innerHTML = '<span class="badge badge-attente">Non vérifié</span>';
                if (zoneVerification) zoneVerification.style.display = 'block';
            }
        }
    }

    // Tri par date d'arrivée la plus proche
    mesReservations.sort((a, b) => new Date(a.dateArrivee) - new Date(b.dateArrivee));

    // Comptage des onglets
    const aujourdhui = window.dateDuJourParis();
    const estPassee = r => sejourPasse(r, aujourdhui);
    const tabValidees = mesReservations.filter(r => r.statut === 'confirmee' && !estPassee(r));
    const tabAttente = mesReservations.filter(r => (r.statut === 'en-attente' || r.statut === 'attente-paiement') && !estPassee(r));
    const tabHistorique = mesReservations.filter(r => r.statut === 'annulee' || estPassee(r));

    const cVal = document.getElementById('client-count-validees');
    const cAtt = document.getElementById('client-count-attente');
    const cHist = document.getElementById('client-count-historique');
    if (cVal) cVal.textContent = tabValidees.length;
    if (cAtt) cAtt.textContent = tabAttente.length;
    if (cHist) cHist.textContent = tabHistorique.length;

    // Sélection selon onglet actif
    let listeAffichee = [];
    if (filtreActifClient === 'validees') listeAffichee = tabValidees;
    else if (filtreActifClient === 'attente') listeAffichee = tabAttente;
    else listeAffichee = tabHistorique;

    const conteneurListe = document.getElementById('reservations-list');
    if (!conteneurListe) return;

    if (listeAffichee.length === 0) {
        conteneurListe.innerHTML = `
            <div style="text-align:center; padding: 40px 20px; color: #5b6066; background: white; border-radius: 12px; border: 1px dashed #cbd5e1;">
                <p style="margin: 0; font-size: 0.95rem;">Aucune réservation dans cette catégorie.</p>
            </div>
        `;
        return;
    }

    conteneurListe.innerHTML = listeAffichee.map(res => {
        const reservationId = typeof res.id === 'string' ? res.id : '';
        const reservationIdPourClic = echapperHTML(
            reservationId.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        );
        const idValide = reservationId.length > 0;
        const logement = echapperHTML(res.logement || 'Domaine complet');
        const dateArrivee = echapperHTML(res.dateArrivee || '');
        const dateDepart = echapperHTML(res.dateDepart || '');
        const message = echapperHTML(res.message || '');
        const estValidee = res.statut === 'confirmee';
        const estAnnulee = res.statut === 'annulee';

        let badgeHtml = '';
        let boutonAction = '';
        let boutonInfos = '';

        if (estValidee) {
            badgeHtml = `<span class="badge badge-valide">● Séjour confirmé</span>`;
            boutonInfos = idValide ? `<button class="btn-action" style="background:#0f172a; color:white;" onclick="ouvrirModalSejour('${reservationIdPourClic}')">🗝️ Consignes & Arrivée</button>` : '';
            boutonAction = idValide ? zoneAnnulationClient(res, reservationIdPourClic, aujourdhui) : '';
        } else if (estAnnulee) {
            badgeHtml = `<span class="badge badge-annule">● Annulée</span>`;
            boutonAction = `<span style="color: #5b6066; font-size: 0.8rem; font-style: italic;">Dossier clos</span>`;
        } else if (res.statut === 'attente-paiement') {
            badgeHtml = `<span class="badge badge-attente">● Paiement non finalisé</span>`;
            boutonAction = `<span style="color: #5b6066; font-size: 0.8rem; font-style: italic;">Sans paiement sous 30 min, la demande est retirée automatiquement.</span>`;
        } else {
            badgeHtml = `<span class="badge badge-attente">● En attente de validation</span>`;
            boutonAction = idValide ? zoneAnnulationClient(res, reservationIdPourClic, aujourdhui) : '';
        }

        let motifBloc = '';
        if (res.motifAnnulation) {
            motifBloc = `
                <div style="margin-top: 10px; background: #fef2f2; border-left: 3px solid #dc2626; padding: 8px 12px; border-radius: 4px; font-size: 0.85rem; color: #b91c1c;">
                    <strong>Motif :</strong> ${echapperHTML(res.motifAnnulation)}
                </div>
            `;
        }

        return `
            <div class="card-sejour">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; margin-bottom: 10px;">
                    <div>
                        <span style="font-weight: 700; color: #3e4d2c; background: #eaf3ea; padding: 4px 10px; border-radius: 16px; font-size: 0.8rem; display: inline-block; margin-bottom: 6px;">
                            ${logement}
                        </span>
                        <h4 style="margin: 0; font-family: var(--serif); font-size: 1.1rem; color: #1e293b;">
                            Du ${dateArrivee} au ${dateDepart}
                        </h4>
                    </div>
                    <div>${badgeHtml}</div>
                </div>

                ${recapTarifaireClient(res)}
                ${message ? `<p style="font-size: 0.85rem; color: #64748b; margin: 8px 0; background: #f8fafc; padding: 8px 12px; border-radius: 6px;"><em>« ${message} »</em></p>` : ''}
                ${motifBloc}

                <div style="margin-top: 14px; display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: 8px; border-top: 1px solid #f1f5f9; padding-top: 12px;">
                    ${boutonInfos}
                    ${boutonAction}
                </div>
            </div>
        `;
    }).join('');
}

function recapTarifaireClient(res) {
    if (typeof window.extraireInfosTarifaires !== 'function') return '';
    const infos = window.extraireInfosTarifaires(res);
    const morceaux = [];
    if (infos.nbPersonnes !== null) morceaux.push(`👥 ${infos.nbPersonnes} pers.`);
    if (infos.optionServiettes !== null) morceaux.push(`🧺 Serviettes : ${infos.optionServiettes ? 'oui' : 'non'}`);
    if (infos.prixTotal !== null) morceaux.push(`💰 ${Number(infos.prixTotal).toLocaleString('fr-FR')} € (estimation)`);
    const paiement = res.paiement;
    const euros = c => `${(c / 100).toLocaleString('fr-FR')} €`;
    if (paiement && paiement.statut === 'paye' && Number.isFinite(paiement.montantSoldeCentimes)) {
        morceaux.push(`Acompte payé : ${euros(paiement.montantPayeCentimes ?? paiement.montantAcompteCentimes)}`);
        morceaux.push(`Solde sur place (espèces ou chèque) : ${euros(paiement.montantSoldeCentimes)}`);
    } else if (paiement && paiement.statut === 'rembourse' && Number.isFinite(paiement.montantRembourseCentimes)) {
        morceaux.push(`Acompte remboursé : ${euros(paiement.montantRembourseCentimes)}`);
    }
    if (!morceaux.length) return '';
    return `<p style="font-size: 0.85rem; color: #475569; margin: 6px 0;">${echapperHTML(morceaux.join(' · '))}</p>`;
}

// 2. MODALE DÉTAILS, CONSIGNES & CONTACT HÔTE
async function ouvrirModalSejour(id) {
    let res;
    try {
        const [{ db }, firestoreSdk] = await Promise.all([
            import('./firebase-config.js'),
            import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js')
        ]);
        const reservationSnapshot = await firestoreSdk.getDoc(
            firestoreSdk.doc(db, 'reservations', id)
        );
        if (!reservationSnapshot.exists()) {
            alert('Cette réservation est introuvable.');
            return;
        }
        res = reservationSnapshot.data();
    } catch (error) {
        console.error('Impossible de charger les détails de la réservation:', error);
        alert('Impossible de charger les détails du séjour. Veuillez réessayer.');
        return;
    }

    document.getElementById('modal-logement-titre').textContent =
        `Modalités — ${res.logement || 'Domaine complet'}`;

    const contenu = document.getElementById('modal-sejour-contenu');
    contenu.innerHTML = `
        <div style="background: #f8fafc; border-radius: 10px; padding: 14px; margin-bottom: 18px; font-size: 0.9rem;">
            <p style="margin: 3px 0;"><strong>Dates réservées :</strong> Du ${echapperHTML(res.dateArrivee || '')} au ${echapperHTML(res.dateDepart || '')}</p>
            <p style="margin: 3px 0;"><strong>Hébergement :</strong> ${echapperHTML(res.logement || 'Domaine complet')}</p>
        </div>

        <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #0f172a;">📍 Adresse & Accès</h4>
        <p style="font-size: 0.88rem; color: #475569; margin: 0 0 14px 0; line-height: 1.5;">
            Une étape à Sailly-Au-Bois<br>
            2 rue Saint-Jean, 62111 Sailly-au-Bois (face à l'église Saint-Sulpice)<br>
            🚗 Stationnement gratuit disponible sur place.
        </p>

        <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #0f172a;">🕒 Horaires</h4>
        <p style="font-size: 0.88rem; color: #475569; margin: 0 0 14px 0;">
            • <strong>Arrivée :</strong> à partir de 17h00<br>
            • <strong>Départ :</strong> avant 10h00
        </p>

        <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #0f172a;">🔑 Remise des clés</h4>
        <p style="font-size: 0.88rem; color: #475569; margin: 0 0 14px 0;">
            Les clés sont à récupérer directement auprès du propriétaire à votre arrivée.
        </p>

        <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #0f172a;">💶 Règlement du séjour</h4>
        <p style="font-size: 0.88rem; color: #475569; margin: 0 0 14px 0;">
            • <strong>Acompte :</strong> 30 % réglés en ligne lors de la réservation<br>
            • <strong>Solde :</strong> le reste de la somme est à régler sur place à votre arrivée, en espèces ou par chèque
        </p>

        <h4 style="margin: 0 0 10px 0; font-size: 0.95rem; color: #0f172a;">🐕 Animaux</h4>
        <p style="font-size: 0.88rem; color: #475569; margin: 0 0 14px 0;">
            Les chiens sont autorisés uniquement à condition que leurs propriétaires s&#39;en occupent bien et veillent au respect des lieux et de la tranquillité du domaine.
        </p>

        <div style="background: #ecfdf5; border-left: 4px solid #10b981; padding: 12px; border-radius: 6px; margin-bottom: 18px;">
            <h4 style="margin: 0 0 6px 0; font-size: 0.9rem; color: #065f46;">📞 Contacter l'hôte</h4>
            <p style="margin: 0; font-size: 0.85rem; color: #047857; line-height: 1.6;">
                Une question sur votre séjour ou une arrivée tardive ?<br>
                Téléphone : <a href="tel:0681738043" style="color: inherit; font-weight: bold; text-decoration: underline;">06 81 73 80 43</a><br>
                Email : <a href="mailto:gitesailly@gmail.com" style="color: inherit; font-weight: bold; text-decoration: underline;">gitesailly@gmail.com</a>
            </p>
        </div>
    `;

    document.getElementById('modal-details-sejour').style.display = 'flex';
}

function fermerModalSejour() {
    document.getElementById('modal-details-sejour').style.display = 'none';
}

// 3. MODIFICATION DU PROFIL
async function enregistrerModifications() {
    const inputNom = document.getElementById('edit-nom').value.trim();
    const inputTel = document.getElementById('edit-tel').value.trim();

    if (inputNom.length < 2 || inputNom.length > 100 ||
        !/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u.test(inputNom) ||
        (inputTel && (!estTelephoneValide(inputTel) || inputTel.length > 25))) {
        afficherMessage('update-message', 'Nom ou téléphone invalide.', '#c53030');
        return;
    }

    try {
        const [{ db }, firestoreSdk] = await Promise.all([
            import('./firebase-config.js'),
            import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js')
        ]);
        await firestoreSdk.setDoc(
            firestoreSdk.doc(db, 'users', window.firebaseAuth.currentUser.uid),
            { nomComplet: inputNom, telephone: inputTel },
            { merge: true }
        );
        afficherMessage('update-message', 'Vos informations ont été enregistrées avec succès.', '#2e7d32');
        await chargerProfilEtReservations();
    } catch (error) {
        console.error('Erreur lors de la mise à jour du profil Firestore:', error);
        afficherMessage('update-message', 'Impossible d’enregistrer vos informations. Veuillez réessayer.', '#c53030');
    }
}

// 4. CHANGEMENT DE MOT DE PASSE
async function changerMotDePasse() {
    const ancienPass = document.getElementById('old-password').value;
    const nouveauPass = document.getElementById('new-password').value;

    if (!ancienPass || !nouveauPass) {
        afficherMessage('password-message', 'Veuillez renseigner les deux champs.', '#c53030');
        return;
    }

    if (nouveauPass.length < 6 || nouveauPass.length > 128) {
        afficherMessage('password-message', 'Le mot de passe doit comporter entre 6 et 128 caractères.', '#c53030');
        return;
    }

    try {
        const authSdk = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
        const utilisateur = window.firebaseAuth.currentUser;
        const identifiants = authSdk.EmailAuthProvider.credential(utilisateur.email, ancienPass);
        await authSdk.reauthenticateWithCredential(utilisateur, identifiants);
        await authSdk.updatePassword(utilisateur, nouveauPass);
        document.getElementById('old-password').value = '';
        document.getElementById('new-password').value = '';
        afficherMessage('password-message', 'Mot de passe mis à jour avec succès.', '#2e7d32');
    } catch (error) {
        console.error('Erreur lors du changement de mot de passe Firebase:', error);
        const message = error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password'
            ? 'L’ancien mot de passe est incorrect.'
            : 'Impossible de modifier le mot de passe. Veuillez vérifier vos informations et réessayer.';
        afficherMessage('password-message', message, '#c53030');
    }
}

// 6. PHOTO DE PROFIL
function gererChangementPhoto(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 500 * 1024) {
        alert('Choisissez une image PNG, JPEG ou WebP de 500 Ko maximum.');
        e.target.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = async function(evt) {
        const base64Photo = evt.target.result;
        if (typeof base64Photo !== 'string' ||
            !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(base64Photo)) {
            alert('Le fichier image sélectionné est invalide.');
            return;
        }
        try {
            const [{ db }, firestoreSdk] = await Promise.all([
                import('./firebase-config.js'),
                import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js')
            ]);
            await firestoreSdk.setDoc(
                firestoreSdk.doc(db, 'users', window.firebaseAuth.currentUser.uid),
                { photo: base64Photo },
                { merge: true }
            );
            await chargerProfilEtReservations();
        } catch (error) {
            console.error('Erreur lors de l’enregistrement de la photo Firestore:', error);
            alert('Impossible d’enregistrer la photo. Vérifiez votre connexion et réessayez.');
        }
    };
    reader.onerror = function() {
        alert('Impossible de lire le fichier image sélectionné.');
    };
    reader.readAsDataURL(file);
}

// 7. LIEN DE VALIDATION
async function envoyerLienValidation() {
    const { envoyerEmailVerification, MESSAGES_EMAIL_COMPTE } = await import('./firebase-config.js');
    const utilisateur = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!utilisateur) {
        alert('Votre session a expiré. Veuillez vous reconnecter.');
        return;
    }
    try {
        await envoyerEmailVerification(utilisateur);
        alert(MESSAGES_EMAIL_COMPTE.verificationEnvoyee(utilisateur.email || recupererEmailActif()));
    } catch (error) {
        console.error('Erreur lors de l’envoi de l’e-mail de vérification Firebase:', error);
        alert(error && error.code === 'auth/too-many-requests'
            ? MESSAGES_EMAIL_COMPTE.verificationTropRapprochee
            : MESSAGES_EMAIL_COMPTE.verificationEchec);
    }
}

// 8. UTILITAIRES
function afficherMessage(elementId, texte, couleur) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.textContent = texte;
    el.style.color = couleur;
    el.style.display = 'block';
    setTimeout(() => { el.style.display = 'none'; }, 4000);
}

