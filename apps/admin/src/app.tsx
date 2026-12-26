import { useEffect } from "react";
import { createBrowserRouter, Navigate } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Layout } from "./components/layout";
import { Spinner } from "./components/ui";
import { refreshSession } from "./lib/api";
import { useSession } from "./lib/hooks";
import { CategoriesPage } from "./pages/categories";
import { DashboardPage } from "./pages/dashboard";
import { InventoryPage } from "./pages/inventory";
import { LoginPage, NoAccessPage } from "./pages/login";
import { NotFoundPage, RouteError } from "./pages/not-found";
import { OrderDetailPage } from "./pages/order-detail";
import { OrdersPage } from "./pages/orders";
import { ProductEditPage } from "./pages/product-edit";
import { ProductNewPage } from "./pages/product-new";
import { ProductsPage } from "./pages/products";
import { ProductsBulkPage } from "./pages/products-bulk";
import { UsersPage } from "./pages/users";

/**
 * Routes, relative to the /admin/ base (vite.config.ts `base`). Every route
 * sits behind the session gate in <App>: the API checks the ADMIN role on
 * every request, so this gate is about a clear UI, not about security.
 */
const router = createBrowserRouter(
  [
    {
      path: "/",
      element: <Shell />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <DashboardPage /> },
        { path: "orders", element: <OrdersPage /> },
        { path: "orders/:orderNumber", element: <OrderDetailPage /> },
        { path: "products", element: <ProductsPage /> },
        { path: "products/new", element: <ProductNewPage /> },
        { path: "products/bulk", element: <ProductsBulkPage /> },
        { path: "products/:id", element: <ProductEditPage /> },
        { path: "inventory", element: <InventoryPage /> },
        { path: "categories", element: <CategoriesPage /> },
        { path: "users", element: <UsersPage /> },
        { path: "login", element: <Navigate to="/" replace /> },
        { path: "*", element: <NotFoundPage /> },
      ],
    },
  ],
  { basename: import.meta.env.BASE_URL.replace(/\/$/, "") },
);

function Shell() {
  const session = useSession();
  if (session.status === "loading") {
    return (
      <div className="auth-screen">
        <Spinner label="Restoring your session" />
      </div>
    );
  }
  if (session.status === "anonymous") return <LoginPage />;
  if (session.user.role !== "ADMIN") return <NoAccessPage email={session.user.email} />;
  return <Layout user={session.user} />;
}

export function App() {
  // Restore the session from the refresh cookie once, on start.
  useEffect(() => {
    void refreshSession();
  }, []);
  return <RouterProvider router={router} />;
}
