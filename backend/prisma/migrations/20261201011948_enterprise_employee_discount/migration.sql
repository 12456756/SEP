-- AlterTable
ALTER TABLE "enterprises" ADD COLUMN     "employeeDiscountEndsAt" TIMESTAMP(3),
ADD COLUMN     "employeeDiscountPercent" INTEGER,
ADD COLUMN     "employeeDiscountStartsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "employeeDiscountPercent" INTEGER,
ADD COLUMN     "originalAnnualPriceCNY" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "employeePriceExpiresAt" TIMESTAMP(3);
