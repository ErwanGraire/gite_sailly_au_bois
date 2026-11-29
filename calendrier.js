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

const TARIFS_LOGEMENTS = {
  domaine: {
    minimumPersonnes: 10,
    maximumPersonnes: 15,
    nuits: {
      2: 750, 3: 1050, 4: 1300, 5: 1550, 6: 1750, 7: 1900
    }
  },
  "Le Pigeonnier": {
    minimumPersonnes: 2,
    maximumPersonnes: 5,
    nuits: {
      1: { 2: 90, 3: 100, 4: 110, 5: 120 },
      2: { 2: 165, 3: 185, 4: 205, 5: 225 },
      3: { 2: 240, 3: 270, 4: 300, 5: 330 },
      4: { 2: 310, 3: 350, 4: 390, 5: 430 },
      5: { 2: 375, 3: 425, 4: 475, 5: 525 },
      6: { 2: 435, 3: 495, 4: 555, 5: 615 },
      7: { 2: 490, 3: 560, 4: 630, 5: 700 }
    }
  },
  "La Bergerie": {
    minimumPersonnes: 1,
    maximumPersonnes: 2,
    nuits: {
      1: { 1: 60, 2: 70 },
      2: { 1: 110, 2: 130 },
      3: { 1: 155, 2: 185 },
      4: { 1: 195, 2: 235 },
      5: { 1: 230, 2: 280 },
      6: { 1: 260, 2: 320 },
      7: { 1: 285, 2: 355 }
    }
  },
  "L'Écurie": {
    minimumPersonnes: 1,
    maximumPersonnes: 2,
    nuits: {
      1: { 1: 60, 2: 70 },
      2: { 1: 110, 2: 130 },
      3: { 1: 155, 2: 185 },
      4: { 1: 195, 2: 235 },
      5: { 1: 230, 2: 280 },
      6: { 1: 260, 2: 320 },
      7: { 1: 285, 2: 355 }
    }
  },
  "L'Étable": {
    minimumPersonnes: 1,
    maximumPersonnes: 3,
    nuits: {
      1: { 1: 65, 2: 75, 3: 85 },
      2: { 1: 120, 2: 140, 3: 160 },
      3: { 1: 170, 2: 200, 3: 230 },
      4: { 1: 215, 2: 255, 3: 295 },
      5: { 1: 255, 2: 305, 3: 355 },
      6: { 1: 290, 2: 350, 3: 410 },
      7: { 1: 320, 2: 390, 3: 460 }
    }
  },
  "Le Grenier": {
    minimumPersonnes: 1,
    maximumPersonnes: 4,
    nuits: {
      1: { 1: 70, 2: 80, 3: 85, 4: 90 },
      2: { 1: 130, 2: 150, 3: 160, 4: 170 },
      3: { 1: 185, 2: 215, 3: 230, 4: 245 },
      4: { 1: 235, 2: 275, 3: 295, 4: 315 },
      5: { 1: 280, 2: 330, 3: 355, 4: 380 },
      6: { 1: 320, 2: 380, 3: 410, 4: 440 },
      7: { 1: 355, 2: 425, 3: 460, 4: 495 }
    }
  }
};

function calculerPrixReservation(logement, nuits, personnes, serviettes) {
  const tarif = logement.includes("Domaine complet")
    ? TARIFS_LOGEMENTS.domaine
    : TARIFS_LOGEMENTS[logement];
  if (!tarif || !Number.isInteger(nuits) || nuits < (logement.includes("Domaine complet") ? 2 : 1) ||
      !Number.isInteger(personnes) || personnes < tarif.minimumPersonnes || personnes > tarif.maximumPersonnes) {
    return null;
  }

  const prixNuit = nombreNuits => logement.includes("Domaine complet")
    ? tarif.nuits[nombreNuits]
    : tarif.nuits[nombreNuits] && tarif.nuits[nombreNuits][personnes];
  const nuitsTarifees = Math.min(nuits, 7);
  let total = prixNuit(nuitsTarifees);
  if (total === undefined) return null;
  if (nuits > 7) {
    total += (nuits - 7) * (prixNuit(7) - prixNuit(6));
  }

  const prixServiettes = serviettes ? personnes * PRIX_SERVIETTES_PAR_PERSONNE : 0;
  return {
    nuits,
    nbPersonnes: personnes,
    optionServiettes: serviettes === true,
    prixTotal: total + prixServiettes,
    prixServiettes,
    personnes,
    prixHebergement: total,
    total: total + prixServiettes
  };
}

window.calculerPrixReservation = calculerPrixReservation;

const PRIX_SERVIETTES_PAR_PERSONNE = 5;

function obtenirTarif(logement) {
  if (typeof logement !== 'string') return null;
  return logement.includes("Domaine complet") ? TARIFS_LOGEMENTS.domaine : (TARIFS_LOGEMENTS[logement] || null);
}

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
window.obtenirTarifLogement = obtenirTarif;

function getLogementSelectionne() {
  const select = document.getElementById('booking-logement') || document.getElementById('admin-filter-logement');
  return select ? select.value : "Domaine complet (5 logements)";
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

      const log = logement;
      // Si domaine complet réservé, tous les sous-logements sont occupés
      if (log.includes("Domaine complet")) {
        LISTE_LOGEMENTS.forEach(l => {
          occupationParDate[iso][l] = r.statut;
        });
        occupationParDate[iso]["Domaine complet"] = r.statut;
      } else {
        occupationParDate[iso][log] = r.statut;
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
          <option value="Domaine complet (5 logements)">Domaine complet</option>
          ${LISTE_LOGEMENTS.map(l => `<option value="${l}" ${logementActif === l ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="calendar-wrapper">
      ${selectAdminHtml}
      <div class="calendar-nav">
        <button type="button" id="prev-month">&larr; Précédent</button>
        <h4>${moisNoms[currentMonth]} ${currentYear}</h4>
        <button type="button" id="next-month">Suivant &rarr;</button>
      </div>
      <div class="calendar-grid" id="days-grid"></div>
      <div class="calendar-legend">
        <div class="legend-item"><span class="legend-color legend-dispo"></span> Disponible</div>
        ${isAdmin ? '<div class="legend-item"><span class="legend-color legend-pending"></span> En attente validation</div>' : ''}
        <div class="legend-item"><span class="legend-color legend-booked"></span> Indisponible / Réservé</div>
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
      // Vue globale admin
      const nbOccupes = Object.keys(occJour).length;
      if (nbOccupes >= 5 || occJour["Domaine complet"]) {
        statutJour = 'booked';
      } else if (nbOccupes > 0) {
        statutJour = 'pending';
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
      if (statutJour === 'booked') {
        dayEl.classList.add('booked');
        dayEl.title = `Réservé : ${Object.keys(occJour).join(', ')}`;
      } else if (statutJour === 'pending') {
        dayEl.classList.add('pending');
        dayEl.title = `Demande en attente : ${Object.keys(occJour).join(', ')}`;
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