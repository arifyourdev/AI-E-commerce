-- AlterTable
ALTER TABLE "products" ADD COLUMN     "colour" VARCHAR(50) NOT NULL DEFAULT '',
ADD COLUMN     "group_id" UUID;

-- CreateIndex
CREATE INDEX "products_group_id_idx" ON "products"("group_id");
