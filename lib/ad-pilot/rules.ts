export const pilotOrigin = "https://gearswipe-preview.goldshore.workers.dev";
export const maxCreativeBytes = 256 * 1024;
export const slots = {
  "article-inline": "Inside an article",
  "loop-insert": "After the fourth listing card",
  "template-header": "Template sponsor header",
} as const;

export function previewAllowed(origin: string, enabled: boolean): boolean {
  return enabled && origin === pilotOrigin;
}

export function pilotRole(email: string, operator: boolean, invite: string) {
  const identity = email.trim().toLowerCase();
  if (!identity || !invite.trim()) return null;
  if (identity === invite.trim().toLowerCase()) return operator ? null : "advertiser";
  return operator ? "publisher" : null;
}

export function validDestination(raw: string, verifiedHost: string): boolean {
  try {
    const url = new URL(raw);
    return verifiedHost.length > 0 && url.protocol === "https:" && url.host === verifiedHost &&
      !url.username && !url.password;
  } catch { return false; }
}

export function imageMime(data: Uint8Array, claimed: string): "image/png" | "image/jpeg" | null {
  if (data.length > maxCreativeBytes) return null;
  const prefix = (bytes: number[]) => bytes.every((b, i) => data[i] === b);
  if (claimed === "image/png" && prefix([137, 80, 78, 71, 13, 10, 26, 10])) return claimed;
  if (claimed === "image/jpeg" && prefix([255, 216, 255])) return claimed;
  return null;
}
