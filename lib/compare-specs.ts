import { isDropshipCheckoutEnabled } from "./dropship-checkout.ts";
import type { D1Like } from "./license-pool.ts";
import {
  LISTED_INVENTORY_SQL,
  listedRowToStoreProduct,
  type ListedInventoryRow,
  type ListedProductOptions,
} from "./shop-catalog.ts";
import type { StoreProduct } from "./store-catalog.ts";

/**
 * Side-by-side /compare tables for the products GearSwipe actually sells.
 *
 * Every product here is a listed inventory record that passes the exact
 * /shop gates (LISTED_INVENTORY_SQL is reused, never copied). Spec values
 * are read from the supplier's own product description (the feed's
 * `source_description`) only, never from GearSwipe's edited
 * `gs_description`, so every value keeps supplier provenance. Nothing is
 * typed in by hand: if the supplier text does not state a spec, the cell
 * is `null` and the page shows it as a dash
 * rather than guessing. This keeps provenance with the supplier record
 * (AGENTS.md: external data is evidence, AI interpretation stays separate)
 * and means a newly listed product shows up with no code change.
 */

export type CompareRowDef = {
  label: string;
  /** Returns the value the supplier text states, or null when it says nothing. */
  read: (text: string) => string | null;
};

export type CompareCategoryDef = {
  /** Matches the inventory `category` value, case-insensitively. */
  category: string;
  title: string;
  intro: string;
  rows: CompareRowDef[];
};

export type CompareCell = { label: string; value: string | null };

export type CompareProduct = {
  product: StoreProduct;
  model: string | null;
  cells: CompareCell[];
};

export type CompareGroup = {
  id: string;
  title: string;
  intro: string;
  rowLabels: string[];
  products: CompareProduct[];
};

const YES = "Yes";

function flag(pattern: RegExp, value: string = YES): (text: string) => string | null {
  return (text) => (pattern.test(text) ? value : null);
}

function inches(text: string): string | null {
  const match = text.match(/(\d+(?:\.\d+)?)[-\s]?(?:In\.|inch(?:es)?\b|")/i);
  return match ? `${match[1]}"` : null;
}

function din(text: string): string | null {
  const match = text.match(/\b([12])-DIN\b/i) ?? text.match(/\b(single|double)-DIN\b/i);
  if (!match) return null;
  const size = match[1].toLowerCase();
  return size === "1" || size === "single" ? "Single-DIN" : "Double-DIN";
}

function screenStyle(text: string): string | null {
  if (/floating/i.test(text)) return "Floating";
  if (/L-Shape/i.test(text)) return "L-shape, in-dash";
  if (/touch\s?screen/i.test(text)) return "In-dash";
  return null;
}

function inputs(text: string): string | null {
  const match = text.match(/\b((?:USB|Aux|AV)(?:\/(?:USB|Aux|AV))+)\b/i);
  if (match) return match[1].split("/").map((part) => part.toUpperCase() === "AUX" ? "Aux" : part.toUpperCase()).join(", ");
  return /\bUSB\b/i.test(text) ? "USB" : null;
}

function peakWatts(text: string): string | null {
  const match = text.match(/([\d,]+)[-\s]Watts?[-\s]Max/i) ?? text.match(/([\d,]+)\s+watts max/i);
  return match ? `${match[1]} W` : null;
}

function ohms(text: string): string | null {
  const match = text.match(/(\d+(?:\.\d+)?)[-\s]Ohm/i);
  return match ? `${match[1]} ohm` : null;
}

function enclosure(text: string): string | null {
  const parts: string[] = [];
  if (/shallow[-\s]mount/i.test(text)) parts.push("Shallow-mount");
  if (/\bsealed\b/i.test(text)) parts.push("Sealed");
  if (/\bported\b|\bvented\b/i.test(text)) parts.push("Ported");
  if (/carpeted/i.test(text)) parts.push("carpeted");
  return parts.length === 0 ? null : parts.join(", ");
}

function builtInAmp(text: string): string | null {
  const match = text.match(/built[-\s]in\s+(class\s+\w+\s+)?amp/i);
  if (!match) return null;
  return match[1] ? `Yes, ${match[1].trim().replace(/^class/i, "Class")}` : YES;
}

function coverage(text: string): string | null {
  const match = text.match(/up to\s+([\d,]+)\s*sq\.?\s*ft/i);
  return match ? `Up to ${match[1]} sq. ft.` : null;
}

function boosterUse(text: string): string | null {
  if (/home and office/i.test(text)) return "Home and office";
  if (/\b(vehicle|car|truck)\b/i.test(text)) return "Vehicle";
  if (/in-building|indoor/i.test(text)) return "Indoor";
  return null;
}

function cellular(text: string): string | null {
  return /\b5G\b/.test(text) ? "5G" : null;
}

function appControl(text: string): string | null {
  return /\bIoT\b|smart link|\bapp\b/i.test(text) ? YES : null;
}

export const COMPARE_CATEGORIES: CompareCategoryDef[] = [
  {
    category: "Car stereos",
    title: "Car stereos",
    intro: "Screen size, dash fit and phone mirroring are the three things that decide a head unit.",
    rows: [
      { label: "Screen", read: inches },
      { label: "Dash fit", read: din },
      { label: "Screen style", read: screenStyle },
      { label: "Apple CarPlay", read: flag(/CarPlay/i) },
      { label: "Android Auto", read: flag(/Android Auto/i) },
      { label: "Bluetooth", read: flag(/\bBT\b|Bluetooth/i) },
      { label: "Wi-Fi", read: flag(/Wi-?Fi/i) },
      { label: "HD Radio", read: flag(/HD Radio/i) },
      { label: "Dolby Atmos", read: flag(/Dolby Atmos/i) },
      { label: "SiriusXM ready", read: flag(/SiriusXM Ready/i) },
      { label: "Inputs", read: inputs },
    ],
  },
  {
    category: "Car subwoofers",
    title: "Car subwoofers",
    intro: "Loaded enclosures, ready to wire in. Check the depth you have behind the seat and whether you already run an amp.",
    rows: [
      { label: "Driver size", read: inches },
      { label: "Peak power", read: peakWatts },
      { label: "Impedance", read: ohms },
      { label: "Enclosure", read: enclosure },
      { label: "Built-in amp", read: builtInAmp },
      { label: "Bass knob", read: flag(/bass knob/i, "Wired remote") },
    ],
  },
  {
    category: "Cell signal boosters",
    title: "Cell signal boosters",
    intro: "Both need registering with your carrier before use. Size the coverage to the space you need to fill.",
    rows: [
      { label: "Coverage", read: coverage },
      { label: "Made for", read: boosterUse },
      { label: "Network", read: cellular },
      { label: "App / smart control", read: appControl },
    ],
  },
];

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Pulls the maker's model number out of the supplier text, e.g. "DMH-W3050NEX" or "F20G-5S-IoT". */
export function readModel(text: string): string | null {
  const match = text.match(/\b([A-Z][A-Z0-9]{0,6}-[A-Z0-9]{2,}(?:-[A-Za-z0-9]+)*)\b/);
  return match ? match[1] : null;
}

/** Supplier text only: GearSwipe's edited description is copy, not supplier evidence. */
export function specText(row: { source_description?: string | null }): string {
  return row.source_description ?? "";
}

/** Sold through GearSwipe checkout, or an external listing with a cleared purchase link. */
export function isBuyableNow(product: StoreProduct): boolean {
  return (
    product.actionType === "dropship" ||
    (product.actionType === "external" && Boolean(product.externalPurchaseUrl))
  );
}

export type CompareInventoryRow = ListedInventoryRow & { source_description?: string | null };

/** Same gates as /shop, plus the supplier description the specs are read from. */
export const COMPARE_INVENTORY_SQL = LISTED_INVENTORY_SQL.replace(/^SELECT /, "SELECT source_description, ");

export function buildCompareGroups(
  rows: CompareInventoryRow[],
  options: ListedProductOptions = {},
): CompareGroup[] {
  const groups: CompareGroup[] = [];
  for (const def of COMPARE_CATEGORIES) {
    const products = rows
      .filter((row) => (row.category ?? "").trim().toLowerCase() === def.category.toLowerCase())
      .map((row) => {
        const text = specText(row);
        return {
          product: listedRowToStoreProduct(row, options),
          model: readModel(row.source_description ?? ""),
          cells: def.rows.map((rowDef) => ({ label: rowDef.label, value: rowDef.read(text) })),
        };
      })
      // Only what a shopper can buy right now, the same rule /shop uses for its sections.
      .filter(({ product }) => isBuyableNow(product))
      .sort((a, b) => (a.product.priceCents ?? 0) - (b.product.priceCents ?? 0));
    if (products.length < 2) continue;
    // Drop a spec row no product states: an all-dash row tells the shopper nothing.
    const keep = def.rows.map((_, index) => products.some((p) => p.cells[index].value !== null));
    groups.push({
      id: slugify(def.title),
      title: def.title,
      intro: def.intro,
      rowLabels: def.rows.filter((_, index) => keep[index]).map((r) => r.label),
      products: products.map((p) => ({ ...p, cells: p.cells.filter((_, index) => keep[index]) })),
    });
  }
  return groups;
}

export async function loadCompareGroups(
  db: D1Like | undefined,
  options: ListedProductOptions = { dropshipCheckout: isDropshipCheckoutEnabled() },
): Promise<CompareGroup[]> {
  if (!db) return [];
  try {
    const { results } = await db.prepare(COMPARE_INVENTORY_SQL).all<CompareInventoryRow>();
    return buildCompareGroups(results, options);
  } catch (error) {
    console.error("Compare lookup failed; showing no comparisons.", error);
    return [];
  }
}
