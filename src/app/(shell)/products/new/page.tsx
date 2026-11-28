import { ProductScreen } from "@/features/decks/ui/product-screen";

export const metadata = { title: "New product" };

export const dynamic = "force-dynamic";

export default function NewProductPage() {
  return <ProductScreen />;
}
