import { Decimal } from "@prisma/client/runtime/library";

export interface IProduct {
    id: number;
    name: string;
    price: Decimal;
    stock: number;
    unit: string;
    category: string;
    description: string;
    image: string;
    createdAt: Date;
    updatedAt: Date;
    /** Average of the reviews (1 decimal), null without reviews. Computed, never stored */
    ratingAverage?: number | null;
    ratingCount?: number;
}
