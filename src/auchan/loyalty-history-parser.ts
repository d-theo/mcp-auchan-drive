/**
 * loyalty-history-parser.ts — Parse le HTML de GET /fidelite/ma-carte/historique?id={waoohAccountNumber}
 * Même approche que loyalty-parser.ts : regex sur le HTML brut, pas de cheerio/jsdom.
 *
 * Important : le paramètre "id" (numéro de compte Waaoh, voir getLoyaltyInfo().waoohAccountNumber)
 * est obligatoire — sans lui, le site retourne une page éditoriale générique (subType "EDITORIAL")
 * au lieu de l'historique personnel.
 *
 * Deux générations de markup coexistent côté site, gérées ici :
 *   - actuelle (2026.11, classes "card-history-item__") ;
 *   - antérieure (classes "m-waaohHistory__"), conservée en repli.
 * Un parseur qui ne connaît qu'une seule des deux renvoie [] sans erreur : c'est
 * indiscernable d'un historique vide, d'où le double jeu de sélecteurs.
 */

import type { LoyaltyTransaction } from '../types.js';
import { parsePrice, decode } from './html-utils.js';

export type { LoyaltyTransaction };

/**
 * Structure HTML actuelle (classes "card-history-item__") :
 * ```html
 * <div class="card-history-item" role="listitem">
 *   <div class="card-history-item__icon">
 *     <svg class="n-icon n-icon--l"><use href="/loyalty-renderer/icons/nest-icons.svg#drive"/></svg>
 *   </div>
 *   <div class="card-history-item__details">
 *     <p class="card-history-item__date text-body-xs">19/11/2026</p>
 *     <p class="card-history-item__place text-body-s-strong">Auchan Drive Bordeaux Bouliac</p>
 *   </div>
 *   <p class="card-history-item__amount text-body-m-strong">+2.03 &#x20AC;</p>
 * </div>
 * ```
 * Le montant négatif porte la classe supplémentaire "-negative" (le signe "-" est déjà
 * dans le texte). Le canal n'est plus écrit en clair : il se déduit de l'icône
 * (`#drive`, `#store_mode`) puis, à défaut, du nom du point de vente.
 *
 * Ancienne structure (repli, classes "m-waaohHistory__") :
 * ```html
 * <div class="m-waaohHistory" role="listitem">
 *   <div class="m-waaohHistory__date">17/09/2026</div>
 *   <div class="m-waaohHistory__deliveryType">Drive</div>
 *   <div class="m-waaohHistory__deliveryPlace">Auchan Drive Supermarché Villefranche</div>
 *   <div class="m-waaohHistory__amount -minus">-6.04</div>
 * </div>
 * ```
 */
export function parseLoyaltyHistoryPage(rawHtml: string): LoyaltyTransaction[] {
  const transactions: LoyaltyTransaction[] = [];
  const html = decode(rawHtml);

  const itemStarts = collectItemStarts(html);

  for (let i = 0; i < itemStarts.length; i++) {
    const start = itemStarts[i];
    const end = i + 1 < itemStarts.length ? itemStarts[i + 1] : html.length;
    const block = html.slice(start, end);

    const date = field(block, 'card-history-item__date', 'm-waaohHistory__date');
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(date)) continue;

    const storeName = field(block, 'card-history-item__place', 'm-waaohHistory__deliveryPlace');
    const channel = channelOf(block, storeName);

    const rawAmount = normalizeAmount(field(block, 'card-history-item__amount', 'm-waaohHistory__amount'));
    if (!rawAmount) continue;

    const isNegative = rawAmount.startsWith('-');
    const numPart = rawAmount.replace(/^[+-]/, '');
    if (!/^\d+[,.]\d{2}$/.test(numPart)) continue;

    const absCents = parsePrice(numPart);
    const amountCents = isNegative ? -absCents : absCents;

    const sign = isNegative ? '-' : '+';
    const euros = Math.floor(absCents / 100);
    const cents = String(absCents % 100).padStart(2, '0');
    const amountFormatted = `${sign}${euros},${cents} €`;

    transactions.push({ date, channel, storeName, amountCents, amountFormatted });
  }

  return transactions;
}

/** Positions de début de chaque transaction, quelle que soit la génération de markup. */
function collectItemStarts(html: string): number[] {
  const starts: number[] = [];
  const tagRe = /<div[^>]*\bclass="([^"]*)"[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const classes = m[1].split(/\s+/).filter(Boolean);
    // Comparaison sur le jeton complet : `card-history-item__date` ne doit pas
    // passer pour la racine `card-history-item`.
    if (classes.includes('card-history-item') || classes.includes('m-waaohHistory')) {
      starts.push(m.index);
    }
  }
  return starts;
}

/**
 * Contenu texte du premier élément portant l'une des classes données, '' si absent.
 * La classe est comparée en jeton complet (elle peut être en première position dans
 * l'attribut, donc sans espace devant : un `\s` obligatoire la manquerait).
 */
function field(block: string, ...classNames: string[]): string {
  const tagRe = /<[a-z][a-z0-9]*\b[^>]*\bclass="([^"]*)"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(block)) !== null) {
    const classes = m[1].split(/\s+/).filter(Boolean);
    if (!classes.some((c) => classNames.includes(c))) continue;
    const after = block.slice(m.index + m[0].length);
    const textM = after.match(/^\s*([^<]+)/);
    return textM ? decode(textM[1]).replace(/\s+/g, ' ').trim() : '';
  }
  return '';
}

/**
 * Canal de la transaction. Écrit en clair dans l'ancien markup, déduit de l'icône
 * (`nest-icons.svg#drive` / `#store_mode`) puis du nom du point de vente sinon.
 */
function channelOf(block: string, storeName: string): string {
  const explicit = field(block, 'm-waaohHistory__deliveryType');
  if (explicit) return explicit;

  const iconM = block.match(/nest-icons\.svg#([a-z_]+)/i);
  const icon = iconM?.[1]?.toLowerCase();
  if (icon === 'drive') return 'Drive';
  if (icon === 'store_mode' || icon === 'store') return 'Magasin';

  if (/\bdrive\b/i.test(storeName)) return 'Drive';
  if (/(hyper|super)\s*march|march[ée]/i.test(storeName)) return 'Magasin';
  return '';
}

/** Ne garde que le nombre signé : "+2.03 €" → "+2.03". */
function normalizeAmount(raw: string): string {
  return raw.replace(/[^\d,.\-+]/g, '').trim();
}
