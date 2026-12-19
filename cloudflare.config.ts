import { bindings, defineConfig, exports } from "cf/config";

// Programmatic equivalent of wrangler.toml for @cloudflare/vite-plugin 2.x,
// which no longer reads Wrangler configuration files. Keep this in sync with
// wrangler.toml: wrangler.toml remains the deploy contract for
// `wrangler deploy`; this file is what the Vite plugin builds and runs
// against. Bindings that are part of the canonical application contract live
// here (and in wrangler.toml); everything else stays in the Cloudflare
// dashboard — see DEPLOYMENT.md § Dashboard Configuration.
export default defineConfig({
  worker: {
    name: "gearswipe",
    entrypoint: "./worker/index.ts",
    // enable_nodejs_process_v2 is the default from compatibility_date
    // 2025-09-15 onward; this Worker is pinned 38 days earlier, so it
    // otherwise gets the old minimal `process`. The SSR bundle's
    // import.meta.url polyfill falls back to process.cwd(), so the minimal
    // process made every server-rendered route throw at module scope.
    // Setting the flag alone fixes that without pulling in a year of
    // unrelated compatibility changes. Drop it if compatibilityDate is ever
    // moved past 2025-09-15, where it becomes redundant.
    compatibilityDate: "2025-08-08",
    compatibilityFlags: ["nodejs_compat", "enable_nodejs_process_v2"],
    env: {
      // Canonical production catalog/job store. `db/index.ts` fails closed
      // when DB is unavailable.
      DB: bindings.d1({
        id: "f6a19265-b859-4573-8815-5e1907a519e3",
        name: "gearswipe",
      }),
      // Product media (lib/inventory-images.ts; app/api/admin/intake uploads).
      ASSETS_R2: bindings.r2({ name: "gearswipe-revisit-media" }),
      // Canonical backend boundary for GearSwipe-originated API operations.
      GS_API: bindings.worker({ worker: "gs-api" }),
    },
    exports: {
      GearSwipeDiscoveryWorkflow: exports.workflow({
        name: "gearswipe-discovery",
      }),
      GearSwipeTargetedSearchWorkflow: exports.workflow({
        name: "gearswipe-targeted-search",
      }),
      GearSwipeProductResearchWorkflow: exports.workflow({
        name: "gearswipe-product-research",
      }),
      GearSwipeEditorialWorkflow: exports.workflow({
        name: "gearswipe-editorial",
      }),
    },
  },
});
