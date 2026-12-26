-- AlterTable
ALTER TABLE "product_images" ADD COLUMN     "option_value" VARCHAR(100);

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "brand" VARCHAR(100) NOT NULL DEFAULT '';
