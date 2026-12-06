# GearSwipe operator access

The shop's Admin link and the blog's Operator link both open `/admin`.
Cloudflare Access handles sign-in. GearSwipe verifies the signed
`Cf-Access-Jwt-Assertion` and checks the verified email against the Worker
allowlist before serving operator pages or APIs.

## Configure Cloudflare Access

In Zero Trust, create a self-hosted application for GearSwipe operators. Add
these destinations to the same application so all routes use the same audience.

| Host | Paths |
| --- | --- |
| `gearswipe.com` | `/admin`, `/admin/*`, `/api/admin`, `/api/admin/*` |
| `www.gearswipe.com` | `/admin`, `/admin/*`, `/api/admin`, `/api/admin/*` |

Use an Allow policy for approved operator emails and enable the organization's
approved sign-in provider. Keep the public catch-all policy for shoppers and
readers. Verify that the more specific operator application takes precedence
on both hosts.

## Configure the production Worker

Set these runtime values on the `gearswipe` Worker under **Settings → Variables
and Secrets**.

| Setting | Value |
| --- | --- |
| `CLOUDFLARE_ACCESS_TEAM_DOMAIN` | The Zero Trust team hostname, such as `example.cloudflareaccess.com` |
| `CLOUDFLARE_ACCESS_AUDIENCE` | The GearSwipe operator application's Audience (AUD) tag |
| `GEARSWIPE_ADMIN_EMAILS` | Comma-separated approved emails matching the Access Allow policy |

## Verify the flow

1. In a private window, open `/shop` and `/blog` on both hosts. Check that each public page opens without prompting for sign-in.
2. Follow the Admin or Operator link. Check that Cloudflare prompts for sign-in and returns the approved operator to the requested page.
3. Open `/admin/articles` directly and verify that the deep link survives sign-in. Confirm that a signed-in operator can load a protected admin API.
4. From a fresh session, check that protected pages and APIs require Access. Confirm that a signed-in account outside the allowlist cannot enter.

If GearSwipe shows **Operator sign-in unavailable**, check which Access
application matches the URL, then compare the Worker team hostname and audience
with the Access application. If GearSwipe shows **Access denied** after sign-in,
compare the verified account email with the Worker allowlist. Use Zero Trust
Access logs to confirm which application and policy handled the request.

## Local development

The NextAuth operator fallback is available in development and test with
`GEARSWIPE_ENABLE_NEXTAUTH_OPERATOR_FALLBACK=true`. The session must have the
admin role and an email in `GEARSWIPE_ADMIN_EMAILS`. Local password sign-in also
requires `GEARSWIPE_ENABLE_LOCAL_CREDENTIALS=true`, `GEARSWIPE_ADMIN_EMAIL`,
and `GEARSWIPE_ADMIN_PASSWORD`.
