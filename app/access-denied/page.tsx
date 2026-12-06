export default async function AccessDeniedPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const sessionUnavailable = (await searchParams).reason === "session";

  return (
    <main className="gs-page-shell">
      <section className="gs-page-hero">
        <p className="gs-eyebrow">Operator access</p>
        <h1>{sessionUnavailable ? "Operator sign-in unavailable" : "Access denied"}</h1>
        <p className="gs-page-description">
          {sessionUnavailable
            ? "GearSwipe could not verify an operator session. Open the operator area again to start Cloudflare Access sign-in. If this message returns, contact the site administrator."
            : "This account does not have access to GearSwipe operator tools."}
        </p>
        {sessionUnavailable && (
          <a className="gs-button gs-button-primary" href="/admin">Retry operator sign-in</a>
        )}
        <a className="gs-button gs-button-primary" href="/">Return to GearSwipe</a>
      </section>
    </main>
  );
}
