// Descriptions per category for the zero-shot half of identify (1 Dec 2026).
// Several per category, averaged: one prompt per category was weakest on the
// vague categories (Collectibles 0%, Art 42%, Beauty 43% in the first
// report). Add to these when a category keeps getting mixed up.
export const CATEGORY_PROMPTS: Record<string, string[]> = {
  ACCESSORIES: ["a photo of a wristwatch", "a photo of jewelry", "a photo of sunglasses", "a photo of a belt", "a photo of a wallet", "a photo of a hat or cap", "a photo of a necklace or bracelet", "a photo of hair accessories"],
  ART: ["a photo of a painting", "a photo of a canvas artwork", "a photo of a framed picture", "a photo of a pencil sketch or drawing", "a photo of a handmade craft", "a photo of a sculpture", "a photo of art supplies and paints", "a photo of wall art decor"],
  BAGS: ["a photo of a backpack", "a photo of a handbag", "a photo of a tote bag", "a photo of a sling bag", "a photo of a luggage suitcase", "a photo of a school bag", "a photo of a pouch or small bag"],
  BEAUTY: ["a photo of makeup products", "a photo of lipstick", "a photo of skincare bottles", "a photo of perfume", "a photo of nail polish", "a photo of a makeup palette", "a photo of hair care products", "a photo of cosmetics on a table"],
  BIKES: ["a photo of a bicycle", "a photo of a mountain bike", "a photo of a bike part", "a photo of a bicycle helmet", "a photo of an electric scooter"],
  BOOKS: ["a photo of a book", "a photo of a stack of books", "a photo of a textbook", "a photo of a novel", "a photo of comics or manga", "a photo of a notebook or reviewer"],
  CLOTHING: ["a photo of a shirt", "a photo of a dress", "a photo of pants or jeans", "a photo of a jacket or hoodie", "a photo of shoes or sneakers", "a photo of a uniform", "a photo of folded clothes"],
  COLLECTIBLES: ["a photo of a collectible figurine", "a photo of trading cards", "a photo of old coins", "a photo of stamps", "a photo of a vintage collectible", "a photo of an anime figure", "a photo of a limited edition item", "a photo of memorabilia", "a photo of a model car"],
  ELECTRONICS: ["a photo of a phone", "a photo of a laptop", "a photo of headphones", "a photo of a tablet", "a photo of a speaker", "a photo of a camera", "a photo of a charger and cables", "a photo of a smartwatch"],
  FOOD: ["a photo of a meal", "a photo of bread and pastries", "a photo of a cake", "a photo of snacks", "a photo of fruits", "a photo of vegetables", "a photo of a drink", "a photo of home cooked food"],
  FURNITURE: ["a photo of a chair", "a photo of a table", "a photo of a desk", "a photo of a cabinet or shelf", "a photo of a bed or mattress", "a photo of a sofa", "a photo of a lamp"],
  GAMING: ["a photo of a game console", "a photo of a game controller", "a photo of video game discs", "a photo of a gaming keyboard and mouse", "a photo of a handheld gaming device", "a photo of a board game"],
  MUSIC: ["a photo of a guitar", "a photo of a ukulele", "a photo of a keyboard piano", "a photo of drums", "a photo of a microphone", "a photo of a musical instrument"],
  OTHER: ["a photo of a household item", "a photo of kitchenware", "a photo of an object", "a photo of school supplies", "a photo of cleaning supplies", "a photo of a container"],
  PETS: ["a photo of a pet cage", "a photo of pet food", "a photo of a dog leash or collar", "a photo of a pet bed", "a photo of an aquarium", "a photo of pet toys"],
  PLANTS: ["a photo of a potted plant", "a photo of succulents", "a photo of flowers in a pot", "a photo of seedlings", "a photo of a garden plant"],
  SPORTS: ["a photo of a basketball", "a photo of dumbbells", "a photo of a badminton racket", "a photo of sports shoes", "a photo of a yoga mat", "a photo of gym equipment", "a photo of a volleyball or football", "a photo of a skateboard"],
  TOOLS: ["a photo of hand tools", "a photo of a power drill", "a photo of a hammer and screwdriver", "a photo of a toolbox", "a photo of wrenches", "a photo of gardening tools", "a photo of measuring tape"],
  TOYS: ["a photo of a toy", "a photo of a stuffed toy", "a photo of building blocks", "a photo of a toy car", "a photo of a doll", "a photo of children's toys"],
}
