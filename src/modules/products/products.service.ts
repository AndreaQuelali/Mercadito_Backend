import { IServiceResponse } from "../../types";
import { ICreateProduct } from "./dtos/createProduct.dto";
import { IUpdateProduct } from "./dtos/updateProduct.dto";
import { IProduct } from "./interfaces/product.interface";
import prisma from "../../config/prisma";
import { IProductFilter } from "./dtos/productFilter.dto";
import { enqueueProductEmbedding } from "../../tools/embeddingQueue.tool";
import { withRatings } from "../reviews/ratings";

export const createProductService = async (
  payload: ICreateProduct
): Promise<IServiceResponse<IProduct | null>> => {
  try {
    const product = await prisma.product.create({ data: { ...payload } });

    // Index in the background: saving never waits for (or fails because of) the embeddings provider
    void enqueueProductEmbedding(product.id);

    return {
      message: "Product created successfully",
      ok: true,
      data: product
    };
  } catch (error) {
    return {
      message: "Error creating product",
      ok: false,
      data: null,
    };
  }
};

/** Who is looking: the owner and admins still see a hidden product, everyone else gets "not found" */
export interface IProductViewer {
  sellerId?: string | null;
  role?: string;
}

export const getProductByIdService = async (
  id: number,
  viewer?: IProductViewer
): Promise<IServiceResponse<IProduct | null>> => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: Number(id) },
    });
    const canSeeHidden = viewer?.role === "admin" || (!!viewer?.sellerId && viewer.sellerId === product?.sellerId);
    if (!product || (product.hidden && !canSeeHidden)) {
      return { message: "Product not found", ok: false, data: null };
    }
    const [withRating] = await withRatings([product]);
    return { message: "Product fetched", ok: true, data: withRating as unknown as IProduct };
  } catch (error) {
    return { message: "Error fetching product", ok: false, data: null };
  }
};

export const listSellerProductsService = async (
  sellerId: string
): Promise<IServiceResponse<IProduct[] | null>> => {
  try {
    const products = await prisma.product.findMany({
      where: { sellerId },
      orderBy: { createdAt: "desc" },
    });
    if (products.length === 0) {
      return { message: "Products not found", ok: false, data: null };
    }
    return { message: "Seller products", ok: true, data: products as unknown as IProduct[] };
  } catch (error) {
    return { message: "Error reading seller products", ok: false, data: null };
  }
};

export const readProductService = async (
  filter: IProductFilter = {}
): Promise<IServiceResponse<IProduct[]>> => {
  try {
    // Hidden products (SPEC 20) never show in the public catalog
    const where: any = { hidden: false };

    if (filter.name) {
      where.name = { contains: filter.name, mode: "insensitive" };
    }

    if (filter.category) {
      where.category = filter.category;
    }

    if (filter.minPrice !== undefined || filter.maxPrice !== undefined) {
      where.price = {};
      if (filter.minPrice !== undefined) where.price.gte = filter.minPrice;
      if (filter.maxPrice !== undefined) where.price.lte = filter.maxPrice;
    }

    if (filter.startAt || filter.endAt) {
      where.createdAt = {};
      if (filter.startAt) where.createdAt.gte = new Date(filter.startAt);
      if (filter.endAt) where.createdAt.lte = new Date(filter.endAt);
    }

    const result = await prisma.product.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });

    // One aggregated query for every rating, not one per product
    const rated = await withRatings(result);

    // Return empty array instead of error when no products match
    return {
      message: result.length === 0 ? "No products found" : "Products",
      ok: true,
      data: rated as unknown as IProduct[],
    };
  } catch (error) {
    return {
      message: "Error reading products",
      ok: false,
      data: [],
    };
  }
};

export const updateProductService = async (
  id: number,
  payload: IUpdateProduct,
  requesterId: string
): Promise<IServiceResponse<IProduct | null>> => {
  try {
    const existing = await prisma.product.findUnique({
      where: { id: Number(id) },
    });

    if (!existing) {
      return {
        message: "Product not found",
        ok: false,
        data: null,
      };
    }

    // Ownership check — only the seller who created it can update it
    if (existing.sellerId !== requesterId) {
      return {
        message: "Forbidden: you can only update your own products",
        ok: false,
        data: null,
      };
    }

    const updated = await prisma.product.update({
      where: { id: Number(id) },
      data: payload,
    });

    void enqueueProductEmbedding(updated.id);

    return {
      message: "Product updated successfully",
      ok: true,
      data: updated,
    };
  } catch (error) {
    return {
      message: "Error updating product",
      ok: false,
      data: null,
    };
  }
};

export const deleteProductService = async (
  id: number,
  requesterId: string
): Promise<IServiceResponse<IProduct | null>> => {
  try {
    const existing = await prisma.product.findUnique({
      where: { id: Number(id) },
    });

    if (!existing) {
      return {
        message: "Product not found",
        ok: false,
        data: null,
      };
    }

    // Ownership check — only the seller who created it can delete it
    if (existing.sellerId !== requesterId) {
      return {
        message: "Forbidden: you can only delete your own products",
        ok: false,
        data: null,
      };
    }

    const deleted = await prisma.product.delete({
      where: { id: Number(id) },
    });

    return {
      message: "Product deleted successfully",
      ok: true,
      data: deleted,
    };
  } catch (error) {
    return {
      message: "Error deleting product",
      ok: false,
      data: null,
    };
  }
};
