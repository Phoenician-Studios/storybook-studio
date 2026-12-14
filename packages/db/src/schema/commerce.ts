import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { book, asset } from "./book";
import { id, oneOf, timestamp, timestamps } from "./columns";
import { orderStatuses, printJobStatuses, printProducts } from "./enums";
import { address, family, parentUser } from "./family";

/**
 * A print order. Only the parent is ever charged, so it records the parent
 * who placed it and never a child. Money is in integer cents.
 * `promised_ship_by` backs the Mail Order Rule delay notices.
 */
export const order = sqliteTable(
  "orders",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    placedByParentUserId: text("placed_by_parent_user_id").references(() => parentUser.id, {
      onDelete: "set null",
    }),
    shippingAddressId: text("shipping_address_id").references(() => address.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: orderStatuses }).notNull().default("pending_payment"),
    stripeCheckoutSessionId: text("stripe_checkout_session_id").unique(),
    currency: text("currency").notNull().default("usd"),
    subtotalCents: integer("subtotal_cents").notNull().default(0),
    taxCents: integer("tax_cents").notNull().default(0),
    shippingCents: integer("shipping_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull().default(0),
    promisedShipBy: timestamp("promised_ship_by"),
    ...timestamps(),
  },
  (t) => [
    index("orders_family_idx").on(t.familyId),
    check("orders_status_check", oneOf(t.status, orderStatuses)),
    check(
      "orders_amounts_check",
      sql`${t.subtotalCents} >= 0 and ${t.taxCents} >= 0 and ${t.shippingCents} >= 0 and ${t.totalCents} >= 0`,
    ),
  ],
);

/** One product line in an order. */
export const orderItem = sqliteTable(
  "order_item",
  {
    id: id(),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    bookId: text("book_id").references(() => book.id, { onDelete: "set null" }),
    product: text("product", { enum: printProducts }).notNull(),
    quantity: integer("quantity").notNull().default(1),
    unitPriceCents: integer("unit_price_cents").notNull(),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("order_item_order_idx").on(t.orderId),
    check("order_item_product_check", oneOf(t.product, printProducts)),
    check("order_item_quantity_check", sql`${t.quantity} > 0`),
    check("order_item_unit_price_check", sql`${t.unitPriceCents} >= 0`),
  ],
);

/**
 * A print-on-demand job for one order item, with the vendor's ID and tracking.
 * SS-97: the renderer stores the interior PDF (`pdf_asset_id`) and the cover
 * PDF (`cover_pdf_asset_id`), book assets of kind `print_pdf`, so deleting
 * the book deletes them. The `print-files` retention rule deletes them after
 * `delivered_at`, `shipped_at`, or a cancellation (packages/policy retention.ts).
 */
export const printJob = sqliteTable(
  "print_job",
  {
    id: id(),
    orderItemId: text("order_item_id")
      .notNull()
      .references(() => orderItem.id, { onDelete: "cascade" }),
    vendor: text("vendor").notNull(),
    vendorId: text("vendor_id"),
    status: text("status", { enum: printJobStatuses }).notNull().default("queued"),
    pdfAssetId: text("pdf_asset_id").references(() => asset.id, { onDelete: "set null" }),
    coverPdfAssetId: text("cover_pdf_asset_id").references(() => asset.id, { onDelete: "set null" }),
    /** When both PDFs passed preflight and were stored (SS-97). */
    renderedAt: timestamp("rendered_at"),
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    shippedAt: timestamp("shipped_at"),
    /** When the carrier reported delivery; starts the print files' 60 days (SS-97). */
    deliveredAt: timestamp("delivered_at"),
    ...timestamps(),
  },
  (t) => [
    index("print_job_order_item_idx").on(t.orderItemId),
    index("print_job_vendor_idx").on(t.vendor, t.vendorId),
    check("print_job_status_check", oneOf(t.status, printJobStatuses)),
  ],
);
