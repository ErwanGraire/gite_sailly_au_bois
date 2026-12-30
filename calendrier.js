let currentMonth = new Date().getMonth();
let currentYear = new Date().getFullYear();
let selectedArrival = null;
let selectedDeparture = null;

const LISTE_LOGEMENTS = [
  "La Bergerie",
  "L'Écurie",
  "L'Étable",
  "Le Pigeonnier",
  "Le Grenier"
];

// Grille tarifaire, calcul du prix et de l'acompte : voir tarifs.js (chargé avant ce fichier)



// Convertit une valeur Firestore (nombre ou chaîne numérique) en nombre fini, sinon null
function nombreOuNull(valeur) {
  if (typeof valeur === 'number' && Number.isFinite(valeur)) return valeur;
  if (typeof valeur === 'string' && valeur.trim() !== '' && Number.isFinite(Number(valeur))) return Number(valeur);
  return null;
}

function booleenOuNull(valeur) {
  if (typeof valeur === 'boolean') return valeur;
  if (valeur === 'true') return true;
  if (valeur === 'false') return false;
  return null;
}

// Lecture tolérante des infos tarifaires d'une réservation (y compris anciens noms de champs).
// Ne renvoie jamais undefined : chaque valeur est un nombre/booléen ou null.
function extraireInfosTarifaires(res) {
  if (!res || typeof res !== 'object') {
    return { nbPersonnes: null, optionServiettes: null, prixServiettes: null, prixTotal: null, nuits: null, prixRecalcule: false };
  }
  const nbBrut = nombreOuNull(res.nbPersonnes) ?? nombreOuNull(res.nombrePersonnes) ?? nombreOuNull(res.personnes);
  const nbPersonnes = nbBrut !== null && Number.isInteger(nbBrut) && nbBrut > 0 ? nbBrut : null;
  const optionServiettes = booleenOuNull(res.optionServiettes) ?? booleenOuNull(res.serviettes);
  let prixServiettes = nombreOuNull(res.prixServiettes) ?? nombreOuNull(res.supplementServiettes);
  if (prixServiettes === null && optionServiettes !== null) {
    prixServiettes = optionServiettes ? (nbPersonnes !== null ? nbPersonnes * PRIX_SERVIETTES_PAR_PERSONNE : null) : 0;
  }

  let nuits = nombreOuNull(res.nombreNuits);
  if (nuits === null && typeof res.dateArrivee === 'string' && typeof res.dateDepart === 'string') {
    const ecart = Math.round((new Date(`${res.dateDepart}T00:00:00Z`) - new Date(`${res.dateArrivee}T00:00:00Z`)) / 86400000);
    nuits = Number.isFinite(ecart) && ecart > 0 ? ecart : null;
  }

  let prixTotal = nombreOuNull(res.prixTotal) ?? nombreOuNull(res.prixEstime);
  let prixRecalcule = false;
  if (prixTotal === null && res.source !== 'manuel' && nbPersonnes !== null && nuits !== null && typeof res.logement === 'string') {
    const calcul = calculerPrixReservation(res.logement, nuits, nbPersonnes, optionServiettes === true);
    if (calcul) {
      prixTotal = calcul.prixTotal;
      prixRecalcule = true;
    }
  }

  return { nbPersonnes, optionServiettes, prixServiettes, prixTotal, nuits, prixRecalcule };
}

window.extraireInfosTarifaires = extraireInfosTarifaires;

// Grille tarifaire HTML générée depuis TARIFS_LOGEMENTS (source unique, affichée sur gite.html)
function genererGrilleTarifsHTML(logement) {
  const tarif = obtenirTarif(logement);
  if (!tarif) return '';
  const euros = montant => `${montant.toLocaleString('fr-FR')} €`;
  const estDomaine = logement.includes("Domaine complet");
  const nuitsDispo = Object.keys(tarif.nuits).map(Number).sort((a, b) => a - b);
  let entete;
  let lignes;

  if (estDomaine) {
    entete = '<tr><th>Durée</th><th>Forfait (10 à 15 pers.)</th></tr>';
    lignes = nuitsDispo.map(n => `<tr><td>${n} nuits</td><td>${euros(tarif.nuits[n])}</td></tr>`).join('');
  } else {
    const personnes = [];
    for (let p = tarif.minimumPersonnes; p <= tarif.maximumPersonnes; p++) personnes.push(p);
    entete = `<tr><th>Durée</th>${personnes.map(p => `<th>${p} pers.</th>`).join('')}</tr>`;
    lignes = nuitsDispo.map(n =>
      `<tr><td>${n} nuit${n > 1 ? 's' : ''}</td>${personnes.map(p => `<td>${euros(tarif.nuits[n][p])}</td>`).join('')}</tr>`
    ).join('');
  }

  return `
    <div class="tarifs-table-wrapper">
      <table class="tarifs-table">
        <thead>${entete}</thead>
        <tbody>${lignes}</tbody>
      </table>
    </div>
    <p class="tarifs-note">
      Prix total du séjour${estDomaine ? ' (2 nuits minimum)' : ''}. Linge de lit inclus.
      Serviettes de toilette en option : +${PRIX_SERVIETTES_PAR_PERSONNE} € par personne.
    </p>
  `;
}

window.genererGrilleTarifsHTML = genererGrilleTarifsHTML;

function getLogementSelectionne() {
  const select = document.getElementById('booking-logement') || document.getElementById('admin-filter-logement');
  if (select) return select.value;
  // Premier rendu admin : le filtre n'existe pas encore, sa valeur par défaut est la vue globale
  return document.querySelector('.admin-container') ? "Vue Globale" : "Domaine complet (5 logements)";
}

function genererCalendrier() {
  const container = document.getElementById('calendar-container');
  if (!container) return;

  const isAdmin = !!document.querySelector('.admin-container');
  const logementActif = getLogementSelectionne();

  let reservations;
  if (isAdmin) {
    reservations = Array.isArray(window.reservationsData) ? window.reservationsData : [];
  } else {
    reservations = Array.isArray(window.reservationsData) ? window.reservationsData : [];
  }

  // Dictionnaire : { "2026-09-15": { "La Bergerie": "confirmee", "Domaine complet": "en-attente" } }
  const occupationParDate = {};
  const debutMois = new Date(Date.UTC(currentYear, currentMonth, 1));
  const finMois = new Date(Date.UTC(currentYear, currentMonth + 1, 0));

  reservations.forEach(r => {
    if (!r || typeof r !== 'object' || r.statut === 'annulee' ||
        !estDateISOValide(r.dateArrivee) || !estDateISOValide(r.dateDepart)) return;
    const debut = new Date(`${r.dateArrivee}T00:00:00Z`);
    const fin = new Date(`${r.dateDepart}T00:00:00Z`);
    if (Number.isNaN(debut.getTime()) || Number.isNaN(fin.getTime()) || debut > fin) return;
    const logement = typeof r.logement === 'string' ? r.logement : 'Domaine complet (5 logements)';

    // Nuits occupées : de l'arrivée (incluse) au départ (exclu).
    // Départ avant 10h / arrivée à partir de 17h : le jour du départ reste réservable pour une arrivée.
    for (let d = new Date(Math.max(debut.getTime(), debutMois.getTime()));
         d < fin && d <= finMois;
         d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().split('T')[0];
      if (!occupationParDate[iso]) occupationParDate[iso] = {};

      // Si domaine complet réservé, tous les sous-logements sont occupés.
      // Un statut « confirmee » n'est jamais écrasé par une demande en attente sur la même nuit.
      const noter = cle => {
        if (occupationParDate[iso][cle] !== 'confirmee') occupationParDate[iso][cle] = r.statut;
      };
      if (logement.includes("Domaine complet")) {
        LISTE_LOGEMENTS.forEach(noter);
        noter("Domaine complet");
      } else {
        noter(logement);
      }
    }
  });

  const moisNoms = [
    'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
    'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'
  ];

  let selectAdminHtml = '';
  if (isAdmin) {
    selectAdminHtml = `
      <div style="margin-bottom: 15px; text-align: center;">
        <label style="font-weight: 700; margin-right: 8px;">Filtrer le planning :</label>
        <select id="admin-filter-logement" onchange="genererCalendrier()" style="padding: 6px 12px; border-radius: 8px; border: 1px solid #ccc;">
          <option value="Vue Globale">Vue d'ensemble (Toutes réservations)</option>
          <option value="Domaine complet (5 logements)" ${logementActif.includes("Domaine complet") ? 'selected' : ''}>Domaine complet</option>
          ${LISTE_LOGEMENTS.map(l => `<option value="${l}" ${logementActif === l ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="calendar-wrapper">
      ${selectAdminHtml}
      <div class="calendar-nav">
        <button type="button" id="prev-month" aria-label="Mois précédent">&larr; <span class="calendar-nav-label">Précédent</span></button>
        <h4>${moisNoms[currentMonth]} ${currentYear}</h4>
        <button type="button" id="next-month" aria-label="Mois suivant"><span class="calendar-nav-label">Suivant</span> &rarr;</button>
      </div>
      <div class="calendar-grid" id="days-grid"></div>
      <div class="calendar-legend">
        <div class="legend-item"><span class="legend-color legend-dispo"></span> Disponible</div>
        ${isAdmin ? '<div class="legend-item"><span class="legend-color legend-pending"></span> En attente validation</div>' : ''}
        <div class="legend-item"><span class="legend-color legend-booked"></span> Indisponible / Réservé</div>
        ${isAdmin ? `<div class="legend-item"><span class="legend-color bandeau-confirmee"></span> Séjour validé</div>
        <div class="legend-item"><span class="legend-color bandeau-attente"></span> Séjour à traiter</div>
        <div class="legend-item"><span class="legend-color bandeau-bloque"></span> Blocage hôte</div>` : ''}
        ${!isAdmin ? '<div class="legend-item"><span class="legend-color legend-selected"></span> Votre sélection</div>' : ''}
      </div>
    </div>
  `;

  document.getElementById('prev-month').onclick = () => changerMois(-1);
  document.getElementById('next-month').onclick = () => changerMois(1);

  const grid = document.getElementById('days-grid');
  const joursSemaine = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  joursSemaine.forEach(j => {
    grid.innerHTML += `<div class="calendar-day-header">${j}</div>`;
  });

  const premierDuMois = new Date(currentYear, currentMonth, 1);
  const totalJours = new Date(currentYear, currentMonth + 1, 0).getDate();

  let decalage = premierDuMois.getDay() - 1;
  if (decalage === -1) decalage = 6;

  for (let i = 0; i < decalage; i++) {
    grid.innerHTML += `<div class="calendar-day empty"></div>`;
  }

  const todayStr = new Date().toISOString().split('T')[0];

  for (let jour = 1; jour <= totalJours; jour++) {
    const d = new Date(Date.UTC(currentYear, currentMonth, jour));
    const dateStr = d.toISOString().split('T')[0];

    const dayEl = document.createElement('div');
    dayEl.className = 'calendar-day';
    dayEl.dataset.date = dateStr;

    const occJour = occupationParDate[dateStr] || {};
    const isPast = dateStr < todayStr;

    // Analyse de disponibilité selon le choix actif
    let statutJour = 'dispo'; // 'dispo', 'pending', 'booked'

    if (logementActif.includes("Domaine complet")) {
      // Pour le domaine complet : si au moins 1 logement est pris, le domaine entier n'est plus privatisable
      const logementsOccupes = Object.keys(occJour);
      if (logementsOccupes.length > 0) {
        const aDuConfirme = Object.values(occJour).includes('confirmee');
        statutJour = aDuConfirme ? 'booked' : 'pending';
      }
    } else if (isAdmin && logementActif === "Vue Globale") {
      // Vue globale admin : orange tant qu'une demande de la nuit reste à traiter
      // (en attente de validation ou de paiement), rouge si tout ce qui l'occupe est validé.
      const statuts = Object.values(occJour);
      if (statuts.length > 0) {
        statutJour = statuts.every(st => st === 'confirmee') ? 'booked' : 'pending';
      }
    } else {
      // Pour une chambre individuelle
      if (occJour[logementActif]) {
        statutJour = occJour[logementActif] === 'confirmee' ? 'booked' : 'pending';
      }
    }

    // Affichage des numéros et micro-pastilles
    dayEl.innerHTML = `<span>${jour}</span>`;

    if (isPast) {
      dayEl.classList.add('past');
    } else if (isAdmin) {
      // Infobulle : chaque logement occupé avec son statut réel
      const detail = Object.entries(occJour)
        .map(([l, st]) => `${l} : ${st === 'confirmee' ? 'réservé' : 'en attente'}`)
        .join('\n');
      if (statutJour === 'booked') {
        dayEl.classList.add('booked');
        dayEl.title = detail;
      } else if (statutJour === 'pending') {
        dayEl.classList.add('pending');
        dayEl.title = detail;
      } else {
        dayEl.classList.add('dispo');
      }
    } else {
      // Côté Client : Uniquement VERT ou ROUGE
      if (statutJour === 'booked' || statutJour === 'pending') {
        dayEl.classList.add('booked');
        dayEl.title = `${logementActif} non disponible pour la nuit du ${dateStr}`;
        if (selectedDeparture === dateStr) dayEl.classList.add('selected-end');
        // Une nuit occupée peut quand même servir de jour de départ (départ avant 10h, arrivée suivante à 17h)
        if (selectedArrival && !selectedDeparture && dateStr > selectedArrival) {
          dayEl.style.cursor = 'pointer';
          dayEl.title = 'Choisir ce jour comme date de départ';
          dayEl.onclick = () => handleDateClick(dateStr, occupationParDate, logementActif, true);
        }
      } else {
        dayEl.classList.add('dispo');
        if (selectedArrival === dateStr) dayEl.classList.add('selected-start');
        if (selectedDeparture === dateStr) dayEl.classList.add('selected-end');
        if (selectedArrival && selectedDeparture && dateStr > selectedArrival && dateStr < selectedDeparture) {
          dayEl.classList.add('selected-range');
        }
        dayEl.onclick = () => handleDateClick(dateStr, occupationParDate, logementActif);
      }
    }

    grid.appendChild(dayEl);
  }

  // Bandeaux nominatifs : définis dans admin.js, jamais chargés côté client
  if (isAdmin && typeof window.afficherBandeauxPlanning === 'function') {
    window.afficherBandeauxPlanning(grid, logementActif);
  }
}

function reinitialiserSelectionCalendrier() {
  selectedArrival = null;
  selectedDeparture = null;
}

window.reinitialiserSelectionCalendrier = reinitialiserSelectionCalendrier;

function changerMois(dir) {
  currentMonth += dir;
  if (currentMonth < 0) {
    currentMonth = 11;
    currentYear--;
  } else if (currentMonth > 11) {
    currentMonth = 0;
    currentYear++;
  }
  genererCalendrier();
}

function handleDateClick(dateStr, occupationParDate, logementActif, departUniquement = false) {
  const inputArrivee = document.querySelector('input[name="arrivee"]');
  const inputDepart = document.querySelector('input[name="depart"]');

  if (departUniquement && (!selectedArrival || selectedDeparture || dateStr <= selectedArrival)) {
    return;
  }

  if (!selectedArrival || (selectedArrival && selectedDeparture)) {
    selectedArrival = dateStr;
    selectedDeparture = null;
    if (inputArrivee) inputArrivee.value = dateStr;
    if (inputDepart) inputDepart.value = '';
  } else {
    if (dateStr <= selectedArrival) {
      selectedArrival = dateStr;
      if (inputArrivee) inputArrivee.value = dateStr;
    } else {
      // Vérifier si un jour de l'intervalle est indisponible pour CE logement
      let conflict = false;
      // On vérifie chaque nuit du séjour (le jour du départ n'est pas une nuit occupée)
      for (let cur = new Date(`${selectedArrival}T00:00:00Z`); cur < new Date(`${dateStr}T00:00:00Z`); cur.setUTCDate(cur.getUTCDate() + 1)) {
        const iso = cur.toISOString().split('T')[0];
        const occ = occupationParDate[iso] || {};

        if (logementActif.includes("Domaine complet")) {
          if (Object.keys(occ).length > 0) conflict = true;
        } else {
          if (occ[logementActif]) conflict = true;
        }
        if (conflict) break;
      }

      if (conflict) {
        alert(`Certaines dates sélectionnées ne sont pas disponibles pour ${logementActif}.`);
        return;
      }

      selectedDeparture = dateStr;
      if (inputDepart) inputDepart.value = dateStr;
    }
  }
  if (inputArrivee) inputArrivee.dispatchEvent(new Event('change'));
  if (inputDepart && inputDepart.value) inputDepart.dispatchEvent(new Event('change'));
  genererCalendrier();
  if (typeof window.mettreAJourEstimationReservation === 'function') {
    window.mettreAJourEstimationReservation();
  }
}