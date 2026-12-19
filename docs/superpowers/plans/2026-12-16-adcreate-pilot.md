# AdCreate pilot implementation plan
**Goal:** Prove one invited test advertiser can submit and preview a creative, and a separately authorized publisher can approve that revision.
**Architecture:** Preview-only route, isolated D1 migration, static image bytes, configured exact destination, and a shared slot registry. Reuse Cloudflare Access identity; no external fetches or scripts.
**Spec:** docs/superpowers/specs/2026-12-16-adcreate-pilot-design.md

- [ ] Pin role, origin, destination, file and slot validation in tests/ad-pilot.test.mjs; implement lib/ad-pilot/rules.ts after the failing test.
- [ ] Store immutable submissions with separate compare-and-set decisions in the pilot table; exercise the migration and transitions on test SQLite.
- [ ] Add private /ad-pilot upload, per-placement preview, and review. Require reauthorization per request, reject cross-origin posts, restrict preview to the configured host and disabled-by-default flag.
- [ ] Run the focused tests and app build, then deliver a draft PR. No merge, remote migration, deploy, real invitations or payment.
