-- #2921: the sync tick queues one findings check per provider, instead of raising and resolving
-- the provider's findings itself.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'CHECK_PROVIDER_FINDINGS';
