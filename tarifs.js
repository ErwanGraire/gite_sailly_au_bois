// =============================================================================
// GRILLE TARIFAIRE — SOURCE UNIQUE
// Chargé par le navigateur (index, gite, admin, mon-compte) ET par les fonctions
// Netlify (calcul de l'acompte encaissé par Stripe). Ne rien mettre ici qui
// dépende du DOM.
// =============================================================================

// Valeurs exactes du <select id="booking-logement"> d'index.html
const LOGEMENTS_RESERVABLES = [
  "Domaine complet (5 logements)",
  "La Bergerie",
  "L'Écurie",
  "L'Étable",
  "Le Pigeonnier",
  "Le Grenier"
];

const PRIX_SERVIETTES_PAR_PERSONNE = 5;

// Acompte payé en ligne ; le solde est réglé sur place
const TAUX_ACOMPTE = 0.30;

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

function obtenirTarif(logement) {
  if (typeof logement !== 'string') return null;
  return logement.includes("Domaine complet") ? TARIFS_LOGEMENTS.domaine : (TARIFS_LOGEMENTS[logement] || null);
}

// Acompte et solde en centimes (entiers) pour éviter toute erreur d'arrondi
function calculerAcompte(prixTotalEuros) {
  const totalCentimes = Math.round(prixTotalEuros * 100);
  const acompteCentimes = Math.round(totalCentimes * TAUX_ACOMPTE);
  return {
    totalCentimes,
    acompteCentimes,
    soldeCentimes: totalCentimes - acompteCentimes
  };
}

// =============================================================================
// DEMANDE D'ANNULATION PAR LE CLIENT — RÈGLE UNIQUE (affichage mon-compte ET
// contrôle serveur dans netlify/functions/demander-annulation.js)
// Dates au format AAAA-MM-JJ, comparées en jours calendaires du fuseau Europe/Paris.
// =============================================================================

const DELAI_ANNULATION_DOMAINE_JOURS = 7;

// Date du jour AAAA-MM-JJ dans le fuseau du gîte (indépendant du fuseau de l'appareil)
function dateDuJourParis() {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
}

function estDateAAAAMMJJ(valeur) {
  if (typeof valeur !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return false;
  const d = new Date(`${valeur}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valeur;
}

function decalerJours(dateISO, jours) {
  const d = new Date(`${dateISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + jours);
  return d.toISOString().slice(0, 10);
}

// { autorisee, raison, dateLimite }
//   raison : 'statut' | 'deja-demandee' | 'date-inconnue' | 'sejour-commence' | 'delai-depasse' | null
//   dateLimite : dernier jour (inclus) pour demander l'annulation, Domaine complet uniquement
function politiqueAnnulationClient(res, aujourdhui) {
  if (!res || res.source === 'manuel' || !['en-attente', 'confirmee'].includes(res.statut)) {
    return { autorisee: false, raison: 'statut', dateLimite: null };
  }
  if (res.demandeAnnulation) return { autorisee: false, raison: 'deja-demandee', dateLimite: null };
  // Sans date d'arrivée fiable, aucune annulation en ligne : le client contacte le propriétaire
  if (!estDateAAAAMMJJ(res.dateArrivee)) return { autorisee: false, raison: 'date-inconnue', dateLimite: null };
  // Le séjour commence le jour d'arrivée (dès 00:00, heure de Paris)
  if (aujourdhui >= res.dateArrivee) return { autorisee: false, raison: 'sejour-commence', dateLimite: null };

  const dateLimite = typeof res.logement === 'string' && res.logement.includes('Domaine complet')
    ? decalerJours(res.dateArrivee, -DELAI_ANNULATION_DOMAINE_JOURS)
    : null;
  if (dateLimite && aujourdhui > dateLimite) return { autorisee: false, raison: 'delai-depasse', dateLimite };
  return { autorisee: true, raison: null, dateLimite };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOGEMENTS_RESERVABLES,
    TARIFS_LOGEMENTS,
    PRIX_SERVIETTES_PAR_PERSONNE,
    TAUX_ACOMPTE,
    calculerPrixReservation,
    calculerAcompte,
    obtenirTarif,
    dateDuJourParis,
    politiqueAnnulationClient,
    DELAI_ANNULATION_DOMAINE_JOURS
  };
} else {
  window.calculerPrixReservation = calculerPrixReservation;
  window.calculerAcompte = calculerAcompte;
  window.obtenirTarifLogement = obtenirTarif;
  window.dateDuJourParis = dateDuJourParis;
  window.politiqueAnnulationClient = politiqueAnnulationClient;
}
