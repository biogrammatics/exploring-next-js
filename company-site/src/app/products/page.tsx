import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { ProductCard } from "./product-card";

export const metadata: Metadata = {
  title: "Products",
  description:
    "Pichia protein expression products from BioGrammatics, including expression vectors, strains and related laboratory reagents.",
  alternates: { canonical: "/products" },
};

export default async function ProductsPage() {
  const products = await prisma.product.findMany({
    where: { active: true },
    orderBy: { createdAt: "desc" },
  });

  return (
    <main className="container mx-auto px-4 py-8">
      <h1 className="text-3xl font-bold mb-8 text-white drop-shadow-lg">Our Products</h1>

      {products.length === 0 ? (
        // White, like the h1 above it: this page puts its own chrome on the
        // background video rather than in a panel, and gray-500 vanished.
        <p className="text-white/80 drop-shadow">No products available yet.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {products.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      )}
    </main>
  );
}
