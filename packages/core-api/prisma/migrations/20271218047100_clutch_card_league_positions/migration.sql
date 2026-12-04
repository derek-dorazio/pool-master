-- Clutch Card positions (#2030, slice 26.4): every league with a Clutch Card template gets its
-- playing positions, Derek's approved baselines (2026-12-03) and BALLDONTLIE's position codes.
--
-- Leagues by id: NCAAF 37b259d2-…, NBA 09f45f12-…, WNBA 15d608a9-…, NCAA men's basketball
-- 4d18eb42-…, NCAA women's basketball ec248e1f-…, NHL c024b44e-…, MLB e4d6bcae-…, MLS 1d4245e7-…,
-- Champions League 5e1930aa-… and World Cup 1015d5a8-…. The NFL's positions came in 011200/036200.
--
-- Positions the league's composite does not score are listed but not field-eligible, so the roster
-- sync reads them and drops them on purpose: kickers, punters and fullbacks, NHL goalies, MLB
-- pitchers and soccer goalkeepers. Soccer defenders stay pickable (Derek, 2026-12-03).
--
-- Vendor codes come from the vendor documents the fixtures follow (the field each league's player
-- object sends: `position_abbreviation` for college football and the WNBA, `position_code` for the
-- NHL, `position` elsewhere). A combined code such as `G-F` maps to its first position. The codes
-- are re-confirmed on the paid key in January (#2029); a code the vendor sends that is not listed
-- here leaves that player out of the roster, which the recheck shows. MLS and the Champions League
-- have no provider mapping yet, so they get positions only.

-- A position code may start with a digit, as baseball's 1B, 2B and 3B do. It stays capital letters,
-- digits and underscores.
ALTER TABLE "sport_league_positions" DROP CONSTRAINT "sport_league_positions_code_check";
ALTER TABLE "sport_league_positions" ADD CONSTRAINT "sport_league_positions_code_check" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_]*$');

INSERT INTO "sport_league_positions" ("sport_league_id", "code", "display_order", "is_field_eligible", "baseline_rating", "updated_at")
SELECT p.sport_league_id::uuid, p.code, p.display_order, p.is_field_eligible, p.baseline_rating, now()
FROM (VALUES
  -- NCAAF: the NFL's positions and values.
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'QB', 1, true, 22), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'RB', 2, true, 12),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'WR', 3, true, 11), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'TE', 4, true, 8),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'FB', 5, false, 0), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'K', 6, false, 0),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'P', 7, false, 0),
  -- NBA.
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 1, true, 23), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 2, true, 22),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 3, true, 25),
  -- WNBA.
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 1, true, 16), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 2, true, 16),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 3, true, 18),
  -- NCAA men's basketball.
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'G', 1, true, 21), ('4d18eb42-0049-425e-a8f2-2122324123fc', 'F', 2, true, 22),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'C', 3, true, 22),
  -- NCAA women's basketball.
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'G', 1, true, 20), ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'F', 2, true, 21),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'C', 3, true, 22),
  -- NHL.
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'C', 1, true, 4), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'LW', 2, true, 4),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'RW', 3, true, 4), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'D', 4, true, 2),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'G', 5, false, 0),
  -- MLB.
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'C', 1, true, 2), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '1B', 2, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '2B', 3, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '3B', 4, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SS', 5, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 6, true, 3),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'DH', 7, true, 3), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SP', 8, false, 0),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'RP', 9, false, 0),
  -- Soccer: MLS, Champions League, World Cup.
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'F', 1, true, 2), ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'M', 2, true, 1),
  ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'D', 3, true, 1), ('1d4245e7-27e5-4386-bb2f-fad87ef7b8e5', 'GK', 4, false, 0),
  ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'F', 1, true, 2), ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'M', 2, true, 1),
  ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'D', 3, true, 1), ('5e1930aa-989b-4b92-85f0-a3d604f4a546', 'GK', 4, false, 0),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'F', 1, true, 2), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'M', 2, true, 1),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'D', 3, true, 1), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'GK', 4, false, 0)
) AS p(sport_league_id, code, display_order, is_field_eligible, baseline_rating)
WHERE EXISTS (SELECT 1 FROM "sport_leagues" sl WHERE sl."id" = p.sport_league_id::uuid);

-- Each league's BALLDONTLIE codes (provider 6f1e9a52-…), on its BALLDONTLIE mapping.
INSERT INTO "sport_league_position_provider_mappings" ("sport_league_id", "sport_league_position_id", "sport_league_provider_mapping_id", "provider_code", "updated_at")
SELECT pos."sport_league_id", pos."id", m."id", c.provider_code, now()
FROM (VALUES
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'QB', 'QB'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'RB', 'RB'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'WR', 'WR'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'TE', 'TE'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'FB', 'FB'), ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'K', 'K'),
  ('37b259d2-b681-4ca5-94d4-894d5e9bcc10', 'P', 'P'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 'G'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'G', 'G-F'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F-G'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'F', 'F-C'), ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 'C'),
  ('09f45f12-11be-43ac-bfa6-70a53f6e0169', 'C', 'C-F'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 'G'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'G', 'G-F'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F-G'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'F', 'F-C'), ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 'C'),
  ('15d608a9-d556-4a65-9cd9-1093f1a40b61', 'C', 'C-F'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'G', 'G'), ('4d18eb42-0049-425e-a8f2-2122324123fc', 'F', 'F'),
  ('4d18eb42-0049-425e-a8f2-2122324123fc', 'C', 'C'),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'G', 'G'), ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'F', 'F'),
  ('ec248e1f-4468-4ecf-a9cf-51e02eebbf46', 'C', 'C'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'C', 'C'), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'LW', 'L'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'RW', 'R'), ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'D', 'D'),
  ('c024b44e-bb26-42f7-954f-ecdd01a1991d', 'G', 'G'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'C', 'C'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '1B', '1B'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '2B', '2B'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', '3B', '3B'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SS', 'SS'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'OF'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'LF'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'CF'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'OF', 'RF'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'DH', 'DH'),
  ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'SP', 'SP'), ('e4d6bcae-cfca-40f3-b9a9-317fed090296', 'RP', 'RP'),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'F', 'F'), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'M', 'M'),
  ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'D', 'D'), ('1015d5a8-22d1-482d-ba6a-d41c672e32b8', 'GK', 'G')
) AS c(sport_league_id, code, provider_code)
JOIN "sport_league_positions" pos ON pos."sport_league_id" = c.sport_league_id::uuid AND pos."code" = c.code
JOIN "sport_league_provider_mappings" m ON m."sport_league_id" = pos."sport_league_id"
JOIN "provider_leagues" pl ON pl."id" = m."provider_league_id"
  AND pl."provider_id" = '6f1e9a52-3b7d-4c1a-9e2f-0d5b8a7c4e11';
