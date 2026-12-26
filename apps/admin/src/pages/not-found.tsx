import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { EmptyState } from "../components/ui";

export function NotFoundPage() {
  return (
    <EmptyState title="Page not found">
      <Link className="btn" to="/">
        Back to the dashboard
      </Link>
    </EmptyState>
  );
}

/** Last-resort boundary for render errors. Details go to the console, not the screen. */
export function RouteError() {
  const error = useRouteError();
  console.error(error);
  const message = isRouteErrorResponse(error) ? `${error.status} ${error.statusText}` : "An unexpected error occurred.";
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <h1>Something went wrong</h1>
        <p className="muted">{message}</p>
        <a className="btn btn-primary btn-block" href={import.meta.env.BASE_URL}>
          Reload the admin
        </a>
      </div>
    </div>
  );
}
