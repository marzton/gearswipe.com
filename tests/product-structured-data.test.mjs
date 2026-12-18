import assert from "node:assert/strict";
import test from "node:test";

import {
  PRODUCT_DESCRIPTION_MAX,
  productIsSoldHere,
  productJsonLd,
  productMetaDescription,
  productPageUrl,
  serializeJsonLd,
} from "../lib/product-structured-data.ts";
import { listedRowToStoreProduct } from "../lib/shop-catalog.ts";
import { storeProducts } from "../lib/store-catalog.ts";

const listedRow = {
  gs_id: "inv_test_pioneer",
  gs_title: 'Pioneer DMH-W3050NEX 6.8" Touchscreen Car Stereo',
  source_title: "6.8IN BT MLTI MEDIA RCVR",
  gs_description: "Wireless CarPlay and Android Auto on a 6.8 inch screen.",
  category: "Car audio",
  approved_selling_price_cents: 53000,
  external_purchase_url: null,
  source_url: "http://petraimages.com.s3.amazonaws.com/example.jpg",
};

test("a dropship product gets Product markup with an in-stock USD offer", () => {
  const product = listedRowToStoreProduct(listedRow, { dropshipCheckout: true });
  const data = productJsonLd(product);

  assert.equal(data["@type"], "Product");
  assert.equal(data.name, listedRow.gs_title);
  assert.equal(data.sku, "inv_test_pioneer");
  assert.equal(data.url, "https://gearswipe.com/shop/inv_test_pioneer");
  assert.deepEqual(data.image, ["https://gearswipe.com/api/store/image?id=inv_test_pioneer"]);
  assert.deepEqual(data.offers, {
    "@type": "Offer",
    url: "https://gearswipe.com/shop/inv_test_pioneer",
    priceCurrency: "USD",
    price: "530.00",
    availability: "https://schema.org/InStock",
  });
});

test("a listed product that is not yet sold here gets no offer", () => {
  const product = listedRowToStoreProduct(listedRow, { dropshipCheckout: false });
  assert.equal(product.actionType, "external");
  assert.equal(productIsSoldHere(product), false);
  assert.equal("offers" in productJsonLd(product), false);
});

test("a product sold on another site gets no offer", () => {
  const product = listedRowToStoreProduct(
    { ...listedRow, external_purchase_url: "https://www.amazon.com/dp/B000000000" },
    { dropshipCheckout: true },
  );
  assert.equal("offers" in productJsonLd(product), false);
});

test("quote-only products get no offer", () => {
  const quote = storeProducts.find((product) => product.actionType === "quote");
  assert.ok(quote, "the static catalog has a quote product");
  assert.equal("offers" in productJsonLd(quote), false);
});

test("product page URLs encode the id", () => {
  assert.equal(productPageUrl({ id: "a b/c" }), "https://gearswipe.com/shop/a%20b%2Fc");
});

test("the meta description is trimmed to a word boundary", () => {
  const long = "word ".repeat(80);
  const description = productMetaDescription({ name: "Name", description: long });
  assert.ok(description.length <= PRODUCT_DESCRIPTION_MAX);
  assert.ok(description.endsWith("…"));
  assert.equal(productMetaDescription({ name: "Name", description: "  " }), "Name");
});

test("serialized markup cannot close its script element", () => {
  const product = listedRowToStoreProduct(
    { ...listedRow, gs_description: "</script><script>alert(1)</script>" },
    { dropshipCheckout: true },
  );
  const json = serializeJsonLd(productJsonLd(product));
  assert.equal(json.includes("<"), false);
  assert.equal(JSON.parse(json).description, "</script><script>alert(1)</script>");
});
