-- Additional indexes for storefront filtering, order history, admin lists and cleanup.
-- Every statement is idempotent and preserves existing data.
CREATE INDEX IF NOT EXISTS products_category_active_id
ON products(category_id, active, id);

CREATE INDEX IF NOT EXISTS product_collections_collection_product
ON product_collections(collection_id, product_id);

CREATE INDEX IF NOT EXISTS order_items_order_id_id
ON order_items(order_id, id);

CREATE INDEX IF NOT EXISTS order_items_product_id
ON order_items(product_id);

CREATE INDEX IF NOT EXISTS orders_status_created_at
ON orders(status, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_created_at_id
ON orders(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS contact_messages_created_at_id
ON contact_messages(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS inventory_adjustments_product_created
ON inventory_adjustments(product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS cart_items_product_cart
ON cart_items(product_id, cart_id);

CREATE INDEX IF NOT EXISTS wishlist_items_product_cart
ON wishlist_items(product_id, cart_id);
