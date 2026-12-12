"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  clearCart,
  formatMoney,
  type CartEntry,
  getCartCount,
  readCart,
  removeFromCart,
  setCartQuantity,
  summarizeCart,
} from "../../lib/cart";
import { Price } from "../../components/product/price";
import { ShopFooter, ShopNav } from "../../components/shop-chrome";
import { Button } from "../../components/ui/button";
import { Container } from "../../components/ui/container";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Page } from "../../components/ui/page";
import { Sections } from "../../components/ui/sections";
import { Textarea } from "../../components/ui/textarea";

/**
 * Cart page restyled on the vercel/shop framework (MIT): shop chrome,
 * layout primitives, mono prices, and ui form primitives. Cart and
 * checkout-request behavior is unchanged.
 */
export default function CartPage() {
  // Start empty so the server render and first client render agree; the
  // mount effect below syncs from localStorage (initializing from readCart
  // caused a hydration mismatch whenever the cart already had items).
  const [cartEntries, setCartEntries] = useState<CartEntry[]>([]);
  const [message, setMessage] = useState("Review your items and request checkout.");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const syncCart = () => setCartEntries(readCart());
    const handleCartChange = () => syncCart();
    syncCart();
    window.addEventListener("gearswipe-cart-changed", handleCartChange);
    window.addEventListener("storage", handleCartChange);

    return () => {
      window.removeEventListener("gearswipe-cart-changed", handleCartChange);
      window.removeEventListener("storage", handleCartChange);
    };
  }, []);

  const summary = useMemo(() => summarizeCart(cartEntries), [cartEntries]);

  async function submitCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("Sending your checkout request...");

    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("cart", JSON.stringify(summary.lines));
    formData.set("workspace", "Gearswipe");

    const response = await fetch("/api/checkout", {
      method: "POST",
      body: formData,
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setMessage(payload?.message ?? "We could not send the request.");
      setLoading(false);
      return;
    }

    form.reset();
    clearCart();
    setCartEntries([]);
    setMessage(payload.message ?? "Checkout request sent.");
    setLoading(false);
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <ShopNav />
      <main className="flex flex-1 flex-col min-w-0">
        <Page>
          <Container>
            <Sections>
              <div className="grid gap-4">
                <h1 className="text-4xl sm:text-5xl">Review your Gearswipe order.</h1>
                <p className="max-w-2xl text-base text-muted-foreground">
                  Fixed-price products can move through a clean request checkout. Quote items
                  stay visible so custom builds can be handled separately.
                </p>
              </div>

              <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground" role="status">
                {message}
              </p>

              <div className="grid gap-10 lg:grid-cols-10 lg:items-start lg:gap-5">
                <div className="grid gap-10 lg:col-span-6">
                  <div>
                    {summary.lines.length === 0 ? (
                      <p className="text-sm leading-6 text-muted-foreground">
                        Your cart is empty. Add a few items from the shop first.
                      </p>
                    ) : (
                      summary.lines.map((line) => (
                        <article key={line.productId} className="flex gap-4 border-b border-border py-5 first:pt-0">
                          <div className="grid flex-1 gap-2">
                            <div className="flex items-start justify-between gap-4">
                              <div>
                                <p className="text-sm font-medium">{line.name}</p>
                                <p className="mt-0.5 text-sm text-muted-foreground">{line.category}</p>
                              </div>
                              <Price
                                label={line.lineTotalCents === null ? line.priceLabel : formatMoney(line.lineTotalCents)}
                                className="text-sm"
                              />
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <button
                                type="button"
                                aria-label={`Decrease quantity of ${line.name}`}
                                onClick={() => {
                                  setCartQuantity(line.productId, line.quantity - 1);
                                  setCartEntries(readCart());
                                }}
                                className="flex size-8 items-center justify-center rounded-lg border border-border text-sm transition-colors hover:border-foreground"
                              >
                                -
                              </button>
                              <span className="min-w-14 text-center text-sm text-muted-foreground">
                                Qty {line.quantity}
                              </span>
                              <button
                                type="button"
                                aria-label={`Increase quantity of ${line.name}`}
                                onClick={() => {
                                  setCartQuantity(line.productId, line.quantity + 1);
                                  setCartEntries(readCart());
                                }}
                                className="flex size-8 items-center justify-center rounded-lg border border-border text-sm transition-colors hover:border-foreground"
                              >
                                +
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  removeFromCart(line.productId);
                                  setCartEntries(readCart());
                                }}
                                className="text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        </article>
                      ))
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-5">
                    <div className="grid gap-1">
                      <p className="text-sm text-muted-foreground">Items</p>
                      <p className="font-mono text-xl tabular-nums tracking-tight">{getCartCount(cartEntries)}</p>
                    </div>
                    <div className="grid gap-1">
                      <p className="text-sm text-muted-foreground">Fixed-price items</p>
                      <p className="font-mono text-xl tabular-nums tracking-tight">{summary.fixedLineCount}</p>
                    </div>
                    <div className="grid gap-1">
                      <p className="text-sm text-muted-foreground">Quote items</p>
                      <p className="font-mono text-xl tabular-nums tracking-tight">{summary.quoteLineCount}</p>
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={submitCheckout}
                  className="grid gap-5 rounded-lg bg-accent p-5 sm:p-6 lg:sticky lg:top-20 lg:col-span-4"
                >
                  <div className="grid gap-2">
                    <h2 className="text-2xl sm:text-3xl">Send your cart to Gearswipe</h2>
                    <p className="text-sm text-muted-foreground">
                      This queues a purchase review and hands the cart to the store team.
                    </p>
                  </div>

                  <div className="flex items-baseline justify-between gap-4">
                    <span className="text-sm text-muted-foreground">Subtotal</span>
                    <Price label={formatMoney(summary.subtotalCents)} />
                  </div>

                  <div className="grid gap-5">
                    <div className="grid gap-2.5">
                      <Label htmlFor="checkout-name">Name</Label>
                      <Input id="checkout-name" name="name" required placeholder="Your name" className="bg-background" />
                    </div>
                    <div className="grid gap-2.5">
                      <Label htmlFor="checkout-email">Email</Label>
                      <Input
                        id="checkout-email"
                        name="email"
                        type="email"
                        required
                        placeholder="you@example.com"
                        className="bg-background"
                      />
                    </div>
                    <div className="grid gap-2.5">
                      <Label htmlFor="checkout-notes">Notes</Label>
                      <Textarea
                        id="checkout-notes"
                        name="message"
                        rows={5}
                        placeholder="Shipping details, timing, build questions..."
                        className="bg-background"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <Button type="submit" size="lg" disabled={loading || summary.lines.length === 0}>
                      {loading ? "Sending..." : "Request checkout"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      onClick={() => {
                        clearCart();
                        setCartEntries([]);
                      }}
                    >
                      Empty cart
                    </Button>
                  </div>
                </form>
              </div>
            </Sections>
          </Container>
        </Page>
      </main>
      <ShopFooter />
    </div>
  );
}
