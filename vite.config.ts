import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json" with { type: "json" };
import { sites } from "./build/sites-vite-plugin.ts";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

// @cloudflare/vite-plugin 2.x `config` option: a function that receives the
// parsed `cloudflare.config.ts` and returns the customized config. This
// carries the local-development bindings that used to be merged over
// wrangler.toml in the 1.x object form: the site-creator placeholder D1/R2
// bindings from .openai/hosting.json (when present) and the Workflow
// bindings for the classes exported from worker/index.ts. The binding
// objects below mirror what the `bindings` builders in `cf/config` produce.
const localBindingConfig = (config: {
  worker: { name: string; env?: Record<string, unknown> };
}) => ({
  ...config,
  worker: {
    ...config.worker,
    env: {
      // Only add bindings explicitly configured for local development below; do not inherit production resources.
      ...(d1
        ? {
            [d1]: {
              type: "d1",
              id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
              name: "site-creator-d1",
            },
          }
        : {}),
      ...(r2 ? { [r2]: { type: "r2", name: "site-creator-r2" } } : {}),
      GS_DISCOVERY: {
        type: "workflow",
        name: "gearswipe-discovery",
        worker: config.worker.name,
        exportName: "GearSwipeDiscoveryWorkflow",
      },
      GS_TARGETED_SEARCH: {
        type: "workflow",
        name: "gearswipe-targeted-search",
        worker: config.worker.name,
        exportName: "GearSwipeTargetedSearchWorkflow",
      },
      GS_PRODUCT_RESEARCH: {
        type: "workflow",
        name: "gearswipe-product-research",
        worker: config.worker.name,
        exportName: "GearSwipeProductResearchWorkflow",
      },
      GS_EDITORIAL: {
        type: "workflow",
        name: "gearswipe-editorial",
        worker: config.worker.name,
        exportName: "GearSwipeEditorialWorkflow",
      },
    },
  },
});

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
