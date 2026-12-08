import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config/prisma", () => ({
  default: {
    $queryRaw: vi.fn(),
    product: { findUnique: vi.fn(), findMany: vi.fn() },
    review: { groupBy: vi.fn() },
    cart: { findFirst: vi.fn(), create: vi.fn() },
    cartItem: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  },
}));
const embeddings = vi.hoisted(() => ({
  embedQuery: vi.fn(),
  embeddingsAvailable: vi.fn(() => false),
  toVectorLiteral: (v: number[]) => `[${v.join(",")}]`,
}));
vi.mock("../tools/embeddings.tool", () => embeddings);

import prisma from "../config/prisma";
import { getProductByIdService } from "../modules/products/products.service";
import { searchProductsService } from "../modules/search/search.service";
import { addToCartService } from "../modules/carts/carts.service";
import { servicesBackend } from "../modules/assistant/backend";

const db = prisma as any;

const hiddenProduct = { id: 7, name: "Oculto", sellerId: "seller-1", stock: 5, hidden: true, hiddenReason: "Foto" };

beforeEach(() => {
  vi.resetAllMocks();
  embeddings.embeddingsAvailable.mockReturnValue(false);
  db.review.groupBy.mockResolvedValue([]);
});

describe("a hidden product (SPEC 20)", () => {
  it("answers not found to visitors and to other sellers", async () => {
    db.product.findUnique.mockResolvedValue(hiddenProduct);

    expect((await getProductByIdService(7)).ok).toBe(false);
    expect((await getProductByIdService(7, { sellerId: "other-seller", role: "user" })).ok).toBe(false);
  });

  it("is still visible to its owner and to an admin", async () => {
    db.product.findUnique.mockResolvedValue(hiddenProduct);

    const owner = await getProductByIdService(7, { sellerId: "seller-1" });
    const admin = await getProductByIdService(7, { role: "admin" });

    expect(owner.ok).toBe(true);
    expect((owner.data as any).hiddenReason).toBe("Foto");
    expect(admin.ok).toBe(true);
  });

  it("a visible product is public as before", async () => {
    db.product.findUnique.mockResolvedValue({ ...hiddenProduct, hidden: false });
    expect((await getProductByIdService(7)).ok).toBe(true);
  });

  it("never comes out of the search (text ranking SQL and the final read)", async () => {
    db.$queryRaw.mockResolvedValue([{ id: 7 }]);
    db.product.findMany.mockResolvedValue([]);

    await searchProductsService({ q: "tomate", limit: 5, includeOutOfStock: true } as any);

    expect(JSON.stringify(db.$queryRaw.mock.calls[0])).toContain('p.\\"hidden\\" = false');
    expect(db.product.findMany.mock.calls[0][0].where).toEqual({ id: { in: [7] }, hidden: false });
  });

  it("filters hidden products in the vector ranking too", async () => {
    embeddings.embeddingsAvailable.mockReturnValue(true);
    embeddings.embedQuery.mockResolvedValue([0.1, 0.2]);
    db.$queryRaw.mockResolvedValue([]);

    await searchProductsService({ q: "tomate", limit: 5, includeOutOfStock: true } as any);

    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    for (const call of db.$queryRaw.mock.calls) {
      expect(JSON.stringify(call)).toContain('p.\\"hidden\\" = false');
    }
  });

  it("cannot be added to a cart", async () => {
    db.product.findUnique.mockResolvedValue(hiddenProduct);

    const result = await addToCartService("user-1", { productId: 7, quantity: 1 });

    expect(result).toEqual({ ok: false, message: "Product not found" });
    expect(db.cartItem.create).not.toHaveBeenCalled();
  });

  it("is invisible to the assistant", async () => {
    db.product.findUnique.mockResolvedValue(hiddenProduct);
    expect(await servicesBackend.getProduct(7)).toBeNull();

    db.$queryRaw.mockResolvedValue([{ id: 7 }]);
    db.product.findMany.mockResolvedValue([]);
    expect(await servicesBackend.searchProducts({ q: "tomate", limit: 5 })).toEqual([]);
  });
});
