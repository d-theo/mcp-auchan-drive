import { describe, it, expect } from 'vitest';
import { parseSearchResults } from '../../../src/auchan/parser.js';

// HTML minimal qui reproduit la structure réelle d'Auchan Drive
const SAMPLE_HTML = `
<html>
<body>
  <article>
    <a href="/elle-vire-beurre-tendre/pr-C1264653">Voir le produit</a>
    <strong itemprop="brand">ELLE &amp; VIRE</strong>
    <p class="product-thumbnail__description">Beurre tendre doux 82%MG</p>
    <div class="product-price">2,98 €</div>
    <span>11,92 € / kg</span>
    <span class="product-attribute">250g</span>
    <div class="quantity-selector"
         data-product-id="acfdc139-5da2-4e2c-b652-5687fa2932b1"
         data-offer-id="19f46dfd-f09f-5533-9958-a71f53c6adbb"
         data-seller-id="b42fbf5b-51d4-42d0-bad8-abe4e6963846"
         data-seller-type="GROCERY">
    </div>
  </article>
  <article>
    <a href="/president-beurre/pr-C9876543">Voir le produit</a>
    <strong itemprop="brand">PRÉSIDENT</strong>
    <p class="product-thumbnail__description">Beurre doux 250g</p>
    <div class="product-price">3,20 €</div>
    <span>12,80 € / kg</span>
    <span class="product-attribute">250g</span>
    <div class="quantity-selector disabled"
         data-product-id="2fcdbc20-17e8-4b90-bc9b-c16b01cbfa32"
         data-offer-id="cb78e618-695e-5ae8-9844-f5823db358a8"
         data-seller-id="b42fbf5b-51d4-42d0-bad8-abe4e6963846"
         data-seller-type="GROCERY">
    </div>
  </article>
</body>
</html>
`;

describe('parseSearchResults', () => {
  it('retourne un tableau vide pour du HTML sans produits', () => {
    expect(parseSearchResults('<html></html>')).toEqual([]);
  });

  it('retourne 2 produits depuis le HTML sample', () => {
    const products = parseSearchResults(SAMPLE_HTML);
    expect(products).toHaveLength(2);
  });

  it('extrait correctement les IDs du premier produit', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.productId).toBe('acfdc139-5da2-4e2c-b652-5687fa2932b1');
    expect(p.offerId).toBe('19f46dfd-f09f-5533-9958-a71f53c6adbb');
    expect(p.sellerId).toBe('b42fbf5b-51d4-42d0-bad8-abe4e6963846');
    expect(p.sellerType).toBe('GROCERY');
  });

  it('extrait le nom du produit', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.name).toBe('Beurre tendre doux 82%MG');
  });

  it('extrait la marque et décode les entités HTML', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.brand).toBe('ELLE & VIRE'); // &amp; → &
  });

  it("n'utilise pas la mention légale comme marque pour un produit sans marque", () => {
    const html = `
      <article>
        <p class="product-thumbnail__description">Avocat</p>
        <strong>Interdiction de vente de boissons alcooliques aux mineurs de moins de 18 ans</strong>
        <div class="product-price">1,29 €</div>
        <div class="quantity-selector"
             data-product-id="p-1" data-offer-id="o-1"
             data-seller-id="s-1" data-seller-type="GROCERY"></div>
      </article>`;
    const [p] = parseSearchResults(html);
    expect(p.brand).toBeUndefined();
  });

  it('prend le premier <strong> de la description si itemprop="brand" est absent', () => {
    const html = `
      <article>
        <p class="product-thumbnail__description"><strong>AUCHAN BIO</strong> Oeufs frais</p>
        <div class="quantity-selector"
             data-product-id="p-2" data-offer-id="o-2"
             data-seller-id="s-2" data-seller-type="GROCERY"></div>
      </article>`;
    const [p] = parseSearchResults(html);
    expect(p.brand).toBe('AUCHAN BIO');
  });

  it('parse le prix en centimes', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.price).toBe(298); // "2,98 €" → 298
  });

  it('parse le prix au kilo en centimes', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.pricePerKg).toBe(1192); // "11,92 € / kg" → 1192
  });

  it('extrait le format', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.format).toBe('250g');
  });

  it('extrait le code catalogue depuis le href', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.catalogCode).toBe('C1264653');
  });

  it('disponible = true si pas de classe disabled', () => {
    const [p] = parseSearchResults(SAMPLE_HTML);
    expect(p.available).toBe(true);
  });

  it('disponible = false si classe disabled présente', () => {
    const [, p2] = parseSearchResults(SAMPLE_HTML);
    expect(p2.available).toBe(false);
  });

  // Le site insère des encarts « Sponsorisé » qui répètent une carte déjà présente
  // (jusqu'à 3 fois) et y glissent des produits sans rapport avec la recherche.
  const card = (id: string, name: string, extra = '') => `
      <article>
        ${extra}
        <p class="product-thumbnail__description">${name}</p>
        <div class="product-price">2,00 €</div>
        <div class="quantity-selector"
             data-product-id="${id}" data-offer-id="o-${id}"
             data-seller-id="s-1" data-seller-type="GROCERY"></div>
      </article>`;

  it('ne retourne jamais deux fois le même produit (cartes sponsorisées répétées)', () => {
    const html = `<html><body>
      ${card('dup-1', 'Bananes bio Fairtrade')}
      ${card('dup-1', 'Bananes bio Fairtrade', '<span class="sponsored-label">Sponsorisé</span>')}
      ${card('dup-2', 'Bananes Antilles françaises')}
    </body></html>`;

    const products = parseSearchResults(html, 'banane');
    expect(products.map((p) => p.productId)).toEqual(['dup-1', 'dup-2']);
  });

  it('écarte une pub hors sujet quand la requête est fournie', () => {
    const html = `<html><body>
      ${card('pub-1', 'MAGNUM Bâtonnets glacés au chocolat blanc', '<span>Sponsoris&#xE9;</span>')}
      ${card('bio-1', 'Bananes Prix Bas')}
    </body></html>`;

    const products = parseSearchResults(html, 'banane');
    expect(products.map((p) => p.name)).toEqual(['Bananes Prix Bas']);
  });

  it('garde une pub pertinente (au moins un mot de la requête, accents ignorés)', () => {
    const html = `<html><body>
      ${card('pub-2', 'CANDIA Grandlait Lait frais demi-écrémé', '<span>Sponsoris&#xE9;</span>')}
    </body></html>`;

    const products = parseSearchResults(html, 'lait demi ecreme');
    expect(products).toHaveLength(1);
  });

  it('garde les pubs quand aucune requête n\'est fournie (promos sans filtre)', () => {
    const html = `<html><body>
      ${card('pub-3', 'MAGNUM Bâtonnets glacés', '<span>Sponsoris&#xE9;</span>')}
    </body></html>`;

    expect(parseSearchResults(html)).toHaveLength(1);
  });
});
