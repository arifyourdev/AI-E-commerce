"use client";

/** Shown when a server render fails (for example the API is unreachable). Details stay in the server log. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <section className="container empty-state">
      <h1>Something went wrong</h1>
      <p>We could not load this page. Please try again in a moment.</p>
      <button suppressHydrationWarning type="button" className="button button-primary" onClick={() => reset()}>
        Try again
      </button>
    </section>
  );
}
