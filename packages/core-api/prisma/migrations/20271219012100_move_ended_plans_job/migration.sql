-- #3415: the Premium preview notices sweep only finds and queues; the move of every league whose
-- preview has ended to Free is a job of its own, which the sweep queues while any has ended.

-- AlterEnum
ALTER TYPE "PrismaBackgroundJobType" ADD VALUE 'MOVE_ENDED_PLANS_TO_FREE';
