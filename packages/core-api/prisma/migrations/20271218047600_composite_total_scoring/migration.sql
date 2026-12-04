-- 26.2b (#2030): a Clutch Card scores each picked player by their composite scores, summed over the
-- covered Games their team plays, under the contest's scoring profile.

ALTER TYPE "PrismaScoringDefinition" ADD VALUE 'COMPOSITE_TOTAL' BEFORE 'CORRECT_PICK';
