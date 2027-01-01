// Prépare dist/, le seul dossier publié par Netlify (voir netlify.toml).
// Liste blanche : à la racine, seuls les types de fichiers du site sont copiés. README, règles
// Firestore, package.json, netlify/… ne peuvent donc pas se retrouver en ligne par oubli.
// Lancement manuel : node scripts/construire-site.mjs
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = dirname(dirname(fileURLToPath(import.meta.url)));
const SORTIE = join(RACINE, 'dist');

const EXTENSIONS_PUBLIQUES = new Set(['.html', '.css', '.js', '.txt', '.xml', '.ico', '.png', '.svg', '.webmanifest']);
const DOSSIERS_PUBLICS = ['photo_gite'];
const FICHIERS_INTERNES = new Set(['promo-video.html']); // outil interne, à ouvrir en local

rmSync(SORTIE, { recursive: true, force: true });
mkdirSync(SORTIE);

const fichiers = readdirSync(RACINE, { withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.'))
    .map(e => e.name)
    .filter(nom => EXTENSIONS_PUBLIQUES.has(extname(nom).toLowerCase()) && !FICHIERS_INTERNES.has(nom));

for (const nom of [...fichiers, ...DOSSIERS_PUBLICS]) {
    cpSync(join(RACINE, nom), join(SORTIE, nom), { recursive: true });
}

console.log(`dist/ : ${fichiers.length} fichiers + ${DOSSIERS_PUBLICS.join(', ')}\n${fichiers.join('\n')}`);
