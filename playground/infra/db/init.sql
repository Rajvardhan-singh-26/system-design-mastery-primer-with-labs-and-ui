-- Seed data for the cache-aside lab: 1,000 products.
CREATE TABLE products (id int PRIMARY KEY, name text NOT NULL, price numeric(10,2) NOT NULL);
INSERT INTO products
SELECT g, 'Product #' || g, round((random() * 500 + 5)::numeric, 2) FROM generate_series(1, 1000) AS g;
