# Photo model: item names and brands (2 Dec 2026)

What `/api/ai/identify` adds to the category: a more exact item name and, when the photo shows one clearly, the brand. A Stanley tumbler used to come back as "Water bottle" because the model only knew 160 generic names and no brands at all.

## How it works

Zero-shot on the same CLIP ViT-B/32 photo embedding the category already uses. No listing photos are needed and nothing leaves the server.

- **Names:** 494 specific item names (`ml/detail-vocab.json`, "insulated tumbler with handle", "mechanical keyboard", "K-pop photocards") join the 160 generic ones. Every name is scored by how well it matches the photo plus how likely its category is, as before, so the more exact name wins only when the photo supports it.
- **Brands:** 360 branded products from 198 brands that are common on Baylo ("Stanley Quencher tumbler", "Aquaflask water bottle", "Nike Air Force 1 sneakers", "Hanabishi electric fan"). Each product is the average of two sentences: the product, and the product with its brand's logo. A brand is used only when its best product beats the best plain name by **2.5** and the best product of any other brand by **0.5**. Otherwise the plain name stays.

## Test

247 photos the model had never seen, run through the same maths as the server (`src/lib/item-classifier.ts`) and the same 8-bit compressed CLIP image model it runs (re-measured 3 Dec 2026; the first run used the full-precision model):

| Set | Photos | What it checks |
|---|---|---|
| Grocery Store Dataset (phone photos in shops) | 112 | packages of Tropicana, Oatly, Alpro and Arla (brand in the vocabulary), packages of brands that are not, and loose fruit and vegetables |
| Amazon Berkeley Objects | 135 | Puma and Skechers shoes, and 119 products across 60 kinds of item with no known brand |

Brand results at the chosen thresholds:

| | Count |
|---|---|
| Photos with a known brand | 56 |
| ...brand named correctly | 25 (45%) |
| ...a different brand named | 2 |
| Photos with no known brand | 191 |
| ...a brand named anyway | 2 (1%) |

The thresholds favour precision: a missed brand leaves the plain name, which is what the person had before, while a wrong brand has to be deleted from the title. Loosening them (margin 1.5, gap 1) names the same 25 brands but puts a brand on 12 photos that have none.

Most misses are catalogue shoe photos where the logo is small or hidden, and dairy cartons whose brands look alike. Brands printed large on the item (juice, oat milk, tumblers and bottles, electronics) are where it does best.

## Names, before and after (sample)

| Photo | Before | After |
|---|---|---|
| Wine glasses | Electric kettle | Drinking glass |
| Bar stools | Dining chairs | Bar stool |
| Fitted bed sheet | Bed frame | Bed sheets |
| Ankle boots | Shoes | Boots |
| Hoop earrings | Earrings | Hoop earrings |
| Striped rug | Sofa | Rug |
| Folding chair | Chair | Folding chair |
| Tropicana carton | Drinks | Tropicana juice |

## Colour was tried and left out

CLIP's colour reading agreed with the product's listed colour on 25 of 49 photos, and a pixel-based reading on 20 of 49. Half right is worse than leaving it to the person, so colour is not suggested.

## Caveats

- The compressed image model was rebuilt here from the same OpenAI weights with the same recipe (dynamic 8-bit, 88.6 MB), since Hugging Face was not reachable; it should match the server's file closely but is not byte-identical.
- No Stanley photo was in the test sets. Check one with `npx tsx scripts/check-identify.ts tumbler.jpg`.
- To add a brand or product, add a line to `ml/detail-vocab.json` and run `npm run train:detail`.
