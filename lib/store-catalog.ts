export type StoreProductAction = "buy" | "quote" | "external" | "dropship";

export type StoreProductSpec = {
  label: string;
  value: string;
};

/**
 * Provenance for a catalog entry sourced from an external provider
 * (AGENTS.md canonical data principle: source evidence stays attached to
 * the record; dealer cost is never part of this client-safe shape).
 */
export type StoreProductSource = {
  provider: string;
  sku: string;
  upc: string;
  retrievedAt: string;
};

export type StoreProduct = {
  id: string;
  name: string;
  category: string;
  priceLabel: string;
  priceCents: number | null;
  description: string;
  actionLabel: string;
  actionType: StoreProductAction;
  /** Server-observed readiness for dropship; missing or false never enables a button. */
  checkoutAvailable?: boolean;
  badge: string;
  specs?: ReadonlyArray<StoreProductSpec>;
  imageUrl?: string;
  /**
   * Every photo for this product, lead image first. The shop grid card shows
   * the first and swaps to the second on hover; the detail-page carousel
   * (a later cut) reads the same list. Resolve through productImageList —
   * when this is unset it falls back to the single imageUrl. Multi-photo
   * population lands with the photos-to-R2 cut, from the staged image
   * manifest (37 verified photos, 3–5 per SKU).
   */
  imageUrls?: ReadonlyArray<string>;
  /**
   * Purchase URL for an "external" product. Set only when the product is
   * cleared for public sale; a populated field is never sufficient on its
   * own (see the clearance gates documented on previewStoreProducts).
   */
  externalPurchaseUrl?: string;
  /** ASIN of the matched Amazon listing — match evidence, not a buy link. */
  amazonAsin?: string;
  source?: StoreProductSource;
};

export const storeProducts: StoreProduct[] = [
  {
    id: "windows-11-pro-key",
    name: "Windows 11 Pro Key",
    category: "Digital delivery",
    priceLabel: "From $5.49",
    priceCents: 549,
    description:
      "Fast digital activation with a checkout path that stays out of your way.",
    actionLabel: "Add to cart",
    actionType: "buy",
    badge: "Instant",
  },
  {
    id: "antivirus-suite",
    name: "Antivirus Suite",
    category: "Digital delivery",
    priceLabel: "From $14.99",
    priceCents: 1499,
    description:
      "Simple protection products for customers who want setup without friction.",
    actionLabel: "Add to cart",
    actionType: "buy",
    badge: "Protected",
  },
] as const;


/**
 * Unlisted at Robert's direction (Dec 15, 2026): these items have no stock
 * source behind them — a checkout only produced an order-request email —
 * so they are kept here as data but are not public. findStoreProduct,
 * catalog search, the cart, the checkout-request flow, and /shop/[slug]
 * all read `storeProducts`, so an unlisted product cannot be found,
 * searched, carted, or ordered. Move an entry back into `storeProducts`
 * only once it has a verified stock source.
 */
export const unlistedStoreProducts: StoreProduct[] = [
  {
    id: "yubikey-5-nfc",
    name: "YubiKey 5 NFC",
    category: "Security hardware",
    priceLabel: "From $25",
    priceCents: 2500,
    description:
      "Authentication hardware for sign-ins, admin access, and device trust.",
    actionLabel: "Add to cart",
    actionType: "buy",
    badge: "Secure",
  },
  {
    id: "ssd-ram-kit",
    name: "SSD + RAM Kit",
    category: "Parts & upgrades",
    priceLabel: "From $19.99",
    priceCents: 1999,
    description:
      "A restrained catalog lane for useful upgrades, not a crowded parts warehouse.",
    actionLabel: "Add to cart",
    actionType: "buy",
    badge: "Upgrade",
  },
  {
    id: "meta-glasses",
    name: "Meta Glasses",
    category: "Consumer tech",
    priceLabel: "From $299",
    priceCents: 29900,
    description:
      "Premium connected gear that sits comfortably beside the core store mix.",
    actionLabel: "Add to cart",
    actionType: "buy",
    badge: "Featured",
  },
];

/**
 * Christmas Eve launch candidates — Petra-sourced physical goods.
 *
 * These are NOT public catalog entries. A product may move to
 * `storeProducts` (and gain an `externalPurchaseUrl`) only when ALL FOUR
 * clearance gates hold for that exact SKU:
 *   (a) current stock verified,
 *   (b) photo rights for the images used,
 *   (c) per-SKU dropship eligibility confirmed by the supplier,
 *   (d) a buyable Amazon listing exists that matches the exact model
 *       AND variant.
 * Until then the entry lives here and renders only on the operator
 * preview (/admin/launch-preview), marked "Not yet available". Keeping
 * the entries out of `storeProducts` is deliberate: findStoreProduct,
 * catalog search, the cart, and Stripe checkout all read `storeProducts`,
 * so a preview product cannot be searched, carted, or checked out.
 *
 * Prices are Robert-approved list prices (Dec 10, 2026). Where the
 * Amazon street price sat below Petra MAP, the list price is MAP
 * (ESTORE-BUILD-GUIDE §3: MAP is a hard floor). The DMH-W3050NEX lists
 * at $530, its feed MAP: an earlier $429.99 approval was superseded by
 * Robert's Dec 10, 2026 decision to respect the MAP floor.
 *
 * Descriptions are GearSwipe copy written from feed evidence; specs are
 * the feed's factual values. Dealer cost is never stored here.
 */
export const previewStoreProducts: StoreProduct[] = [
  // --- First clearance wave (existing, model-matched Amazon ASINs) ---
  {
    id: "pioneer-dmh-wt5000nex",
    name: "Pioneer DMH-WT5000NEX 9″ Floating Display Receiver",
    category: "Car audio",
    priceLabel: "$699.99",
    priceCents: 69999,
    description:
      "A single-DIN receiver with a floating 9-inch touchscreen that adjusts horizontally, vertically, and by tilt to fit the dash. It runs wired or wireless Apple CarPlay and Android Auto, has Alexa built in, Bluetooth and Wi-Fi, HD Radio, and backup-camera inputs with parking-assist lines.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIODMHWT5000NEX.jpg",
    amazonAsin: "B0F1PJXVWN",
    source: { provider: "Petra Industries", sku: "PIODMHWT5000NEX", upc: "884938519021", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Display", value: "9 in. floating touchscreen, 1024 × 600" },
      { label: "Chassis", value: "Single-DIN, floating display (horizontal / vertical / tilt adjust)" },
      { label: "Power", value: "50 W × 4 max; 22 W × 4 RMS" },
      { label: "Preamp outputs", value: "6-channel, 4 V" },
      { label: "Smartphone", value: "Wired and wireless Apple CarPlay and Android Auto; Alexa built in" },
      { label: "Radio", value: "HD Radio and RDS" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    id: "pioneer-dmh-w3050nex",
    name: "Pioneer DMH-W3050NEX 6.8″ Multimedia Receiver",
    category: "Car audio",
    priceLabel: "$530.00",
    priceCents: 53000,
    description:
      "A 6.8-inch capacitive touchscreen receiver in an L-shaped 2-DIN chassis designed for easier installs. Wired or wireless Apple CarPlay and Android Auto, built-in HD Radio, a Wi-Fi hotspot, Bluetooth hands-free calling and streaming, and SiriusXM readiness cover the daily-drive bases.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIODMHW3050NEX.jpg",
    amazonAsin: "B0DFZL6MBJ",
    source: { provider: "Petra Industries", sku: "PIODMHW3050NEX", upc: "884938514743", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Display", value: "6.8 in. WVGA (800 × 480) capacitive touchscreen" },
      { label: "Chassis", value: "2-DIN, L-shaped" },
      { label: "Power", value: "50 W × 4 peak; 22 W × 4 RMS" },
      { label: "Preamp outputs", value: "6-channel, 4 V" },
      { label: "Smartphone", value: "Wired and wireless Apple CarPlay and Android Auto" },
      { label: "Radio", value: "HD Radio built in; SiriusXM-Ready" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    id: "pioneer-ts-wx1210a",
    name: "Pioneer TS-WX1210A 12″ Powered Subwoofer Enclosure",
    category: "Car audio",
    priceLabel: "$370.00",
    priceCents: 37000,
    description:
      "A 12-inch subwoofer in a sealed, carpeted enclosure with a built-in Class D amplifier, so it needs no separate amp. Variable bass boost, side-panel gain and frequency controls, and a wired remote bass knob make it easy to dial in, and the trapezoidal enclosure can mount in several locations.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIOTSWX1210A.jpg",
    amazonAsin: "B0794XV3VN",
    source: { provider: "Petra Industries", sku: "PIOTSWX1210A", upc: "884938379823", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Woofer", value: "12 in., cellulose fiber cone, urethane surround" },
      { label: "Power handling", value: "1,300 W max; 350 W nominal" },
      { label: "Amplifier", value: "Built-in Class D" },
      { label: "Frequency response", value: "20 Hz – 125 Hz" },
      { label: "Bass boost", value: "Variable, 0–12 dB (40–100 Hz)" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  // --- Held / not yet matched ---
  {
    // HOLD (Robert): feed stock (2 units) is not reserved stock. Needs
    // Petra's reconfirmation of stock AND handling time before it can clear.
    id: "pioneer-dmh-wt6000nex",
    name: "Pioneer DMH-WT6000NEX 10.1″ Floating Display Receiver",
    category: "Car audio",
    priceLabel: "$1,100.00",
    priceCents: 110000,
    description:
      "A floating 10.1-inch HD display on a single-DIN chassis, with Pioneer's Luminous Bar for navigation guidance and lighting that can sync with your music. Wired or wireless Apple CarPlay and Android Auto, Bluetooth, Wi-Fi, HD Radio, and backup-camera inputs round it out.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIODMHWT6000NEX.jpg",
    amazonAsin: "B0DH5PR24Y",
    source: { provider: "Petra Industries", sku: "PIODMHWT6000NEX", upc: "884938518895", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Display", value: "10.1 in. floating touchscreen, 1280 × 720" },
      { label: "Chassis", value: "Single-DIN, floating display (horizontal / vertical / tilt adjust)" },
      { label: "Power", value: "50 W × 4 max; 22 W × 4 RMS" },
      { label: "Preamp outputs", value: "6-channel, 4 V" },
      { label: "Smartphone", value: "Wired and wireless Apple CarPlay and Android Auto" },
      { label: "Radio", value: "HD Radio and RDS" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    id: "pioneer-dmh-wt8000nex",
    name: "Pioneer DMH-WT8000NEX SPHERA 10.1″ Floating Display Receiver",
    category: "Car audio",
    priceLabel: "$1,300.00",
    priceCents: 130000,
    description:
      "Pioneer's SPHERA flagship: a floating 10.1-inch HD touchscreen on a single-DIN chassis, with a luminous bar that gives visual turn-by-turn cues. It supports Dolby Atmos through Apple CarPlay, wired or wireless CarPlay and Android Auto, HD Radio, and Pioneer's Autotuning seat calibration.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIODMHWT8000NE.jpg",
    source: { provider: "Petra Industries", sku: "PIODMHWT8000NE", upc: "884938538053", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Display", value: "10.1 in. floating touchscreen, 720p HD" },
      { label: "Chassis", value: "Single-DIN, floating display" },
      { label: "Power", value: "50 W × 4 peak; 22 W × 4 RMS" },
      { label: "Preamp outputs", value: "6-channel, 4 V" },
      { label: "Smartphone", value: "Wired and wireless Apple CarPlay and Android Auto" },
      { label: "Audio", value: "Dolby Atmos via CarPlay; Pioneer Autotuning" },
      { label: "Radio", value: "HD Radio built in; SiriusXM-Ready" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    id: "pioneer-ts-a3000lb",
    name: "Pioneer TS-A3000LB 12″ Shallow-Mount Preloaded Subwoofer Enclosure",
    category: "Car audio",
    priceLabel: "$280.00",
    priceCents: 28000,
    description:
      "A 12-inch shallow-mount subwoofer preloaded in a carpeted enclosure under 7 inches tall, built for tight cabins and cargo areas. A rubber surround, fully covered steel mesh grille, removable feet, and angled push terminals make it a drop-in bass upgrade.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIOTSA3000LB.jpg",
    source: { provider: "Petra Industries", sku: "PIOTSA3000LB", upc: "884938446655", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Woofer", value: "12 in. shallow-mount" },
      { label: "Power", value: "1,500 W max; 400 W RMS" },
      { label: "Impedance", value: "2 Ω, single voice coil" },
      { label: "Frequency response", value: "20 Hz – 1 kHz" },
      { label: "Enclosure", value: "23-5/8 × 6-3/4 × 13-3/4 in. (W × H × D)" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    // HOLD (Robert): stays in preview regardless of other gates until its
    // UPC (884938450447) is verified against the probable ASIN B0811X5S98.
    // That ASIN is unverified, so it is deliberately NOT recorded here.
    id: "pioneer-ts-a2000lb",
    name: "Pioneer TS-A2000LB 8″ Shallow-Mount Preloaded Subwoofer Enclosure",
    category: "Car audio",
    priceLabel: "$200.00",
    priceCents: 20000,
    description:
      "The compact option: an 8-inch shallow-mount subwoofer in a carpeted preloaded enclosure just over 5 inches tall, made for under-seat and tight cargo spots. A fully covered steel mesh grille, removable feet and cushions, and angled push terminals are included.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/PIOTSA2000LB.jpg",
    source: { provider: "Petra Industries", sku: "PIOTSA2000LB", upc: "884938450447", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Woofer", value: "8 in. shallow-mount" },
      { label: "Power", value: "700 W max; 250 W RMS" },
      { label: "Impedance", value: "2 Ω, single voice coil" },
      { label: "Frequency response", value: "20 Hz – 1.4 kHz" },
      { label: "Enclosure", value: "13-3/4 × 5-1/8 × 9-7/8 in. (W × H × D)" },
      { label: "Warranty", value: "1 year (supplier)" },
    ],
  },
  {
    // HOLD (Robert): no coverage-area claim may be published for this
    // product — Amazon's listing says 4,000 sq ft, the Petra feed says
    // 2,000, and the claim is held until the manufacturer confirms the
    // exact model. Copy and specs below omit coverage entirely.
    id: "hiboost-home-lite",
    name: "HiBoost Home Lite Cell Phone Signal Booster",
    category: "Signal boosters",
    priceLabel: "$399.99",
    priceCents: 39999,
    description:
      "A compact in-building signal booster for small homes, apartments, and light-commercial spaces. It boosts 5G DSS and 4G LTE signals with up to 60 dB of gain, automatic and manual gain controls, and support for multiple users and devices at once. The kit includes a high-gain outdoor directional antenna, an indoor whip antenna, cables, and mounting hardware.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/HBSF10GB5SBTW.jpg",
    source: { provider: "Petra Industries", sku: "HBSF10GB5SBTW", upc: "199874723822", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Max gain", value: "60 dB" },
      { label: "Bands", value: "12/17, 13, 5, 2/25, 4" },
      { label: "Networks", value: "5G DSS, 4G LTE, and legacy cellular" },
      { label: "Certification", value: "FCC Part 20 / ISED certified consumer device" },
      { label: "In the box", value: "Outdoor directional antenna, indoor whip antenna, 32.8 ft and 16.4 ft cables, through-window cable, power supply, mounting accessories" },
      { label: "Warranty", value: "3 years (supplier)" },
      { label: "Model", value: "F10G-5S-BTW" },
    ],
  },
  {
    // Variant caution: the Amazon listing found in the Dec 10 match is a
    // "Deluxe" variant whose model reference differs from Petra's
    // F20G-5S-IOT. UPC 855671006796 is not verified against that listing,
    // so no ASIN is recorded and the product stays unmatched in preview.
    id: "hiboost-15k-smart-link",
    name: "HiBoost 15K Smart Link Cell Phone Signal Booster",
    category: "Signal boosters",
    priceLabel: "$899.99",
    priceCents: 89999,
    description:
      "A carrier-grade in-building booster for large homes, with up to 70 dB of gain across Bands 12, 13, 5, 25/2, and 4 and support for every major US carrier. The HiBoost app monitors signal and device status during setup and after. The kit includes an outdoor wide-band directional antenna, an indoor wide-band panel antenna, two 50-ft low-loss cables, mounts, and the power supply.",
    actionLabel: "Buy on Amazon",
    actionType: "external",
    badge: "Dropship",
    imageUrl: "http://petraimages.com.s3.amazonaws.com/600x600/HBSF20G5SIOT.jpg",
    source: { provider: "Petra Industries", sku: "HBSF20G5SIOT", upc: "855671006796", retrievedAt: "2026-12-10" },
    specs: [
      { label: "Max gain", value: "70 dB" },
      { label: "Rated coverage", value: "7,000–15,000 sq. ft. (supplier rating)" },
      { label: "Bands", value: "12, 13, 5, 25/2, 4" },
      { label: "Max output power", value: "Uplink 17 dBm, downlink 12 dBm" },
      { label: "Monitoring", value: "HiBoost app" },
      { label: "Regulatory", value: "Consumer device — register with your wireless provider before use; fixed in-building use only" },
      { label: "Warranty", value: "3 years (supplier)" },
      { label: "Model", value: "F20G-5S-IOT" },
    ],
  },
];

export function findPreviewStoreProduct(productId: string) {
  return previewStoreProducts.find((product) => product.id === productId) ?? null;
}

export const storeCollections = [
  {
    title: "Fixed-price inventory",
    copy:
      "Standard products move through normal add-to-cart checkout with clear pricing and quick delivery.",
  },
  {
    title: "Rights-aware assets",
    copy:
      "Every image, spec sheet, and vendor asset can be tied to provenance, permissions, and expiry.",
  },
] as const;

export const storeTrustPoints = [
  {
    title: "Minimal, professional layout",
    copy:
      "Clean type, straight borders, and a restrained cadence that reads like a serious retail brand.",
  },
  {
    title: "Mobile-first structure",
    copy:
      "The same system collapses cleanly on smaller screens without cramming the page.",
  },
  {
    title: "Fast path to action",
    copy: "Shop, quote, sign up, or log in without wandering through unnecessary pages.",
  },
] as const;

export const storeCategoryOrder = [
  "All",
  ...new Set(storeProducts.map((product) => product.category)),
] as const;

export function findStoreProduct(productId: string) {
  return storeProducts.find((product) => product.id === productId) ?? null;
}

/**
 * The product's photo list: the explicit imageUrls when set, else the single
 * imageUrl, else empty. Cards and (later) the detail-page carousel read
 * photos only through here, so a product's images live in exactly one shape.
 */
export function productImageList(product: StoreProduct): ReadonlyArray<string> {
  if (product.imageUrls && product.imageUrls.length > 0) return product.imageUrls;
  return product.imageUrl ? [product.imageUrl] : [];
}

/**
 * Products sold through Stripe Checkout with instant license-key delivery.
 * Every other "buy" product keeps the existing email-form checkout flow.
 * This list is client-safe; the server enforces the same rule in
 * lib/stripe-checkout.ts before creating a session.
 */
export const stripeCheckoutProductIds: ReadonlyArray<string> = [
  "windows-11-pro-key",
  "antivirus-suite",
];

export function isStripeCheckoutProductId(productId: string) {
  return stripeCheckoutProductIds.includes(productId);
}

