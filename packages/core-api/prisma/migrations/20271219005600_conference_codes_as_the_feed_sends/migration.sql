-- #2843: two leagues' conference provider codes were not what BALLDONTLIE sends, so every synced
-- team of theirs matched no conference (CONFERENCE_UNMAPPED, no Season team row). A provider code is
-- the feed's own code exactly as sent; the recorded teams responses (tests/fixtures/balldontlie) and
-- a reference-data check hold every league's codes to them.
--
-- NCAA Men's Football: /ncaaf/v1/teams sends the conference's numeric id, never its name. Each id
-- is the one /ncaaf/v1/conferences gives that name (read 2026-12-09), so each row keeps its
-- conference and only its code changes. A team in no conference is sent null and gets none.
--
-- WNBA: /wnba/v1/teams and every game's teams send "Eastern Conference" and "Western Conference".
--
-- Rows are named by id; each update also names the old code, so a row already changed is left alone.
-- Open CONFERENCE_UNMAPPED findings for the old codes settle on the next participants sync.
UPDATE sport_league_conference_provider_mappings SET provider_code = '1', updated_at = now() WHERE id = '99b83d64-84cf-4871-a0cc-a477f2044623' AND provider_code = 'ACC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '2', updated_at = now() WHERE id = 'a1367362-51a1-45e7-a15a-88d9229efd1e' AND provider_code = 'American';
UPDATE sport_league_conference_provider_mappings SET provider_code = '3', updated_at = now() WHERE id = 'e0569878-f7aa-42ce-95b8-d576df977630' AND provider_code = 'Big 12';
UPDATE sport_league_conference_provider_mappings SET provider_code = '4', updated_at = now() WHERE id = '92afab48-7903-4cc7-b1a9-118efab21f7c' AND provider_code = 'Big Ten';
UPDATE sport_league_conference_provider_mappings SET provider_code = '5', updated_at = now() WHERE id = 'a65ae1d4-e62d-4603-8aaa-51ec25d7f067' AND provider_code = 'CUSA';
UPDATE sport_league_conference_provider_mappings SET provider_code = '6', updated_at = now() WHERE id = '6d6161e4-c43b-4d5f-b868-3dfa8bb6ed79' AND provider_code = 'FBS Indep.';
UPDATE sport_league_conference_provider_mappings SET provider_code = '7', updated_at = now() WHERE id = '687b41ef-f2d5-4e47-b0c3-a07cbea920a6' AND provider_code = 'MAC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '8', updated_at = now() WHERE id = '540d18f4-2dff-4338-86de-f781c96c8a98' AND provider_code = 'Mountain West';
UPDATE sport_league_conference_provider_mappings SET provider_code = '9', updated_at = now() WHERE id = 'e1a53221-b9df-4b1c-9f68-9f5900aa4750' AND provider_code = 'Pac-12';
UPDATE sport_league_conference_provider_mappings SET provider_code = '10', updated_at = now() WHERE id = 'dea73180-1409-4bc6-b42b-5133fbbf7b17' AND provider_code = 'SEC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '11', updated_at = now() WHERE id = '91076946-a575-4826-a0bf-5e4eb5c544b2' AND provider_code = 'Sun Belt';
UPDATE sport_league_conference_provider_mappings SET provider_code = '12', updated_at = now() WHERE id = 'd84fe555-5e59-4771-9260-fd340ca5f6f4' AND provider_code = 'Big Sky';
UPDATE sport_league_conference_provider_mappings SET provider_code = '13', updated_at = now() WHERE id = 'ee187a32-ba89-4d7c-b0e7-a44b02f49a7a' AND provider_code = 'CAA';
UPDATE sport_league_conference_provider_mappings SET provider_code = '14', updated_at = now() WHERE id = 'a8e048de-ce2f-43fe-ac8b-57d1b231f602' AND provider_code = 'FCS Indep.';
UPDATE sport_league_conference_provider_mappings SET provider_code = '15', updated_at = now() WHERE id = 'f87b9c09-b769-424b-b253-b96c3a21dae3' AND provider_code = 'Ivy';
UPDATE sport_league_conference_provider_mappings SET provider_code = '16', updated_at = now() WHERE id = '32d24607-822a-4b2b-b146-ff333fc4b289' AND provider_code = 'MEAC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '17', updated_at = now() WHERE id = '93e207aa-3c8f-45a9-9838-7d056820e19d' AND provider_code = 'MVFC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '18', updated_at = now() WHERE id = 'b0972383-ee34-45c9-9150-dfc890e27062' AND provider_code = 'NEC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '19', updated_at = now() WHERE id = '500c4b2f-3718-4f3b-8f8f-411f87ddfaf6' AND provider_code = 'OVC-Big South';
UPDATE sport_league_conference_provider_mappings SET provider_code = '20', updated_at = now() WHERE id = '830081c7-59fe-4f83-9c2d-948f261c9bef' AND provider_code = 'Patriot';
UPDATE sport_league_conference_provider_mappings SET provider_code = '21', updated_at = now() WHERE id = '6f237d28-8ed1-47ec-9d6f-a00948b0ac7e' AND provider_code = 'Pioneer';
UPDATE sport_league_conference_provider_mappings SET provider_code = '22', updated_at = now() WHERE id = '3242b83b-df80-4605-a8c3-e4bb8af68c79' AND provider_code = 'Southern';
UPDATE sport_league_conference_provider_mappings SET provider_code = '23', updated_at = now() WHERE id = '9c3a755a-4d3d-4493-90c5-3d3e281ccb9b' AND provider_code = 'Southland';
UPDATE sport_league_conference_provider_mappings SET provider_code = '24', updated_at = now() WHERE id = '18f80e07-b4a8-43cd-bec8-40cc9d140d6d' AND provider_code = 'SWAC';
UPDATE sport_league_conference_provider_mappings SET provider_code = '25', updated_at = now() WHERE id = '4d0663b4-4fba-4432-9977-666acccfa637' AND provider_code = 'UAC';
UPDATE sport_league_conference_provider_mappings SET provider_code = 'Eastern Conference', updated_at = now() WHERE id = '76bb7c79-da2e-4250-9c86-cb86a933572e' AND provider_code = 'Eastern';
UPDATE sport_league_conference_provider_mappings SET provider_code = 'Western Conference', updated_at = now() WHERE id = '6907ab85-428d-43e5-8263-9a46e1c62d35' AND provider_code = 'Western';
