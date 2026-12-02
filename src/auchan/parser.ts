/**
 * parser.ts — Parse le HTML de GET /recherche?text=<query>
 * Pas de dépendance externe (pas de cheerio / jsdom) : regex sur le HTML brut.
 */

import { parsePrice, decode } from './html-utils.js';

export interface SearchProduct {
  productId: string;   // data-product-id
  offerId: string;     // data-offer-id
  sellerId: string;    // data-seller-id
  sellerType: string;  // data-seller-type
  name: string;        // p.product-thumbnail__description
  brand?: string;      // article > strong (premier)
  price: number;       // centimes — "2,98 €" → 298
  pricePerKg?: number; // centimes — "11,92 € / kg" → 1192
  format?: string;     // span.product-attribute
  available: boolean;  // true si pas class "disabled" sur le quantity-selector
  catalogCode?: string;// href="/produit/pr-C1264653" → "C1264653"
}

/** Extrait la valeur d'un attribut HTML depuis une balise ouvrante. */
function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`));
  return m?.[1];
}

/** Normalise pour comparaison : minuscules, sans accents, ponctuation conservée telle quelle. */
function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const STOPWORDS = new Set([
  'les', 'des', 'une', 'aux', 'est', 'pour', 'avec', 'sans', 'sur', 'dans', 'plus',
]);

/**
 * Vrai si le nom du produit partage au moins un mot significatif avec la requête.
 * Sert uniquement à écarter les encarts publicitaires hors sujet : le site insère des
 * cartes « Sponsorisé » dans les résultats (ex. des glaces MAGNUM pour « banane »).
 * Volontairement permissif (un seul mot suffit) pour ne jamais perdre un résultat
 * pertinent à cause d'une formulation différente.
 */
function matchesQuery(name: string, query: string): boolean {
  const tokens = normalize(query)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  if (tokens.length === 0) return true; // requête sans mot significatif → pas de filtre
  const hay = normalize(name);
  return tokens.some((t) => hay.includes(t));
}

/**
 * Parse le HTML brut de /recherche et retourne la liste des produits.
 * Stratégie :
 *   1. Trouver chaque <div class="quantity-selector" data-product-id="...">
 *   2. Extraire les data-attributes (productId, offerId, sellerId, sellerType)
 *   3. Analyser le contexte HTML autour de chaque sélecteur pour les autres champs
 */
export function parseSearchResults(html: string, query?: string): SearchProduct[] {
  const products: SearchProduct[] = [];

  // Le site répète une même carte plusieurs fois (encarts « Sponsorisé » insérés dans
  // la liste : jusqu'à 3 occurrences du même produitId). Un produit ne doit sortir
  // qu'une fois : on garde la première occurrence, qui est aussi la mieux classée.
  const seen = new Set<string>();

  // Borne le contexte de chaque produit par les balises <article> (une carte produit
  // par <article>) plutôt qu'une fenêtre fixe : les cartes volumineuses (images en
  // plusieurs résolutions, widget d'avis, métadonnées JS...) dépassent facilement
  // quelques ko, ce qui faisait parfois déborder sur la carte précédente ou suivante.
  const articleStarts: number[] = [];
  const artRe = /<article/g;
  let artM: RegExpExecArray | null;
  while ((artM = artRe.exec(html)) !== null) articleStarts.push(artM.index);

  // Balise ouvrante du quantity-selector (chaque produit en a une)
  const tagRe = /<div[^>]+data-product-id="[^"]+"[^>]*>/g;
  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = tagRe.exec(html)) !== null) {
    const tag = tagMatch[0];

    // Ignorer les balises sans class quantity-selector
    if (!tag.includes('quantity-selector')) continue;

    const productId = attr(tag, 'data-product-id');
    const offerId = attr(tag, 'data-offer-id');
    const sellerId = attr(tag, 'data-seller-id');
    const sellerType = attr(tag, 'data-seller-type');

    if (!productId || !offerId || !sellerId || !sellerType) continue;

    let start = 0;
    let end = html.length;
    if (articleStarts.length > 0) {
      for (const pos of articleStarts) {
        if (pos <= tagMatch.index) start = pos;
      }
      for (const pos of articleStarts) {
        if (pos > tagMatch.index) { end = pos; break; }
      }
    }
    const ctx = html.slice(start, end);

    // Nom du produit — extrait le contenu texte complet du paragraphe (strip balises enfants)
    const descM = ctx.match(/class="[^"]*product-thumbnail__description[^"]*"[^>]*>([\s\S]*?)<\/p>/);
    const name = descM
      ? decode(descM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
      : '';

    // Encart publicitaire : Auchan y place des produits sans rapport avec la recherche
    // (« banane » → glaces MAGNUM). On écarte ces cartes quand elles ne partagent aucun
    // mot avec la requête ; les pubs pertinentes restent dans les résultats.
    if (/sponsoris/i.test(ctx) && query && name && !matchesQuery(name, query)) continue;

    if (seen.has(productId)) continue;
    seen.add(productId);

    // Marque — uniquement le <strong itemprop="brand"> de la carte, sinon le premier
    // <strong> de la description. Pas de fallback sur n'importe quel <strong> de la
    // carte : pour les produits sans marque (fruits, poisson frais…), il capturait la
    // mention légale "Interdiction de vente de boissons alcooliques aux mineurs…".
    const brandM =
      ctx.match(/<strong[^>]*itemprop="brand"[^>]*>\s*([^<]+?)\s*<\/strong>/) ??
      (descM?.[1] ?? '').match(/<strong[^>]*>\s*([^<]+?)\s*<\/strong>/);
    const brand = brandM ? decode(brandM[1].trim()) : undefined;

    // Prix principal
    const priceM = ctx.match(/class="[^"]*product-price[^"]*"[^>]*>\s*([\d\s,.'€]+)/);
    const price = priceM ? parsePrice(priceM[1]) : 0;

    // Prix au kilo
    const pkgM = ctx.match(/([\d]+[,.][\d]{2})\s*€\s*\/\s*kg/);
    const pricePerKg = pkgM ? parsePrice(pkgM[1]) : undefined;

    // Format / conditionnement
    const fmtM = ctx.match(/class="[^"]*product-attribute[^"]*"[^>]*>\s*([^<]+)/);
    const format = fmtM ? decode(fmtM[1].trim()) : undefined;

    // Code catalogue depuis href
    const hrefM = ctx.match(/href="[^"]*\/pr-(C\d+)/);
    const catalogCode = hrefM ? hrefM[1] : undefined;

    // Disponibilité
    const available = !tag.includes('disabled');

    products.push({
      productId,
      offerId,
      sellerId: sellerId ?? '',
      sellerType: sellerType ?? '',
      name,
      brand,
      price,
      pricePerKg,
      format,
      available,
      catalogCode,
    });
  }

  return products;
}
