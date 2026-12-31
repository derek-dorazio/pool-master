-- No tier of a team playoff holds fewer than four teams when its field is full (#4367), and the tier
-- layouts no league names go (#4358). Reference data only. Every row is found by its profile's code.

-- Each league on a layout that leaves a tier of two moves to the top 2, 3-4, 5+ one.
UPDATE sport_leagues
SET platform_tier_profile_id = (SELECT id FROM platform_tier_profiles WHERE code = 'SEEDS_2_4_REST'), updated_at = now()
WHERE platform_tier_profile_id IN (SELECT id FROM platform_tier_profiles WHERE code IN ('PLAYOFF_SEEDS_1_4_REST', 'SEEDS_1_2_REST'));

-- A slot already tiered with one of the two names the new layout too: its next auto-tiering places
-- its field by it. A fresh database has no such slot.
UPDATE sport_event_slots
SET platform_tier_profile_id = (SELECT id FROM platform_tier_profiles WHERE code = 'SEEDS_2_4_REST')
WHERE platform_tier_profile_id IN (SELECT id FROM platform_tier_profiles WHERE code IN ('PLAYOFF_SEEDS_1_4_REST', 'SEEDS_1_2_REST'));

UPDATE platform_tier_profiles
SET description = 'Three tiers by playoff seed: the top 2 seeds, seeds 3 and 4, then every seed from 5 on. For a playoff field of six to eight seeds per conference or league, so each tier holds at least four teams.', updated_at = now()
WHERE code = 'SEEDS_2_4_REST';

-- Their ranges and sources go by cascade.
DELETE FROM platform_tier_profiles
WHERE code IN ('PLAYOFF_SEEDS_1_4_REST', 'SEEDS_1_2_REST', 'TIERS_7_OF_2', 'TIERS_6_OF_2', 'TIERS_4_OF_3');
