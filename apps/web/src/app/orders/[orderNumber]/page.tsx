import type { Metadata } from "next";
import { OrderView } from "./order-view";

export const metadata: Metadata = { title: "Your order", robots: { index: false, follow: false } };

type Props = { params: Promise<{ orderNumber: string }> };

export default async function OrderPage({ params }: Props) {
  const { orderNumber } = await params;
  // The guest's access cookie is scoped to the upper-case path, so always use the canonical form.
  return (
    <div className="container page">
      <OrderView orderNumber={orderNumber.toUpperCase()} />
    </div>
  );
}
