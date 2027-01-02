import { sportVocabulary } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { zCreateContestRequest } from '@poolmaster/contract/sdk/schemas';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { z } from 'zod';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildRefusalOfferPath } from '@/features/leagues/league-routing';
import { FormPage, QueryState, refusalOf, type StatedRefusal } from '@/features/shared/ui';
import type { ContestConfigTemplateChoiceDto, CreateContestSetUpStartDto, CreateContestSetUpTypeDto, LeagueDto, SportEventDto } from '@/lib/api';
import { contestNamePart, contestSetupPart } from '../contest-form';
import { contestFormPart, joinFormParts, type ContestFormPart } from '../contest-form-part';
import { createContestWrite } from '../contest-setup-writes';
import { contestTemplateChoiceQueryOptions } from '../contest-template-reads';
import { PickPreviewDialog } from '../pick-preview-dialog';
import { SquaresGamesState, type SquaresGames } from '../squares-games-state';
import { sportEventQueryOptions } from '../use-contest-schedule';

/** What is being set up: the format, the preset's start and the event, as the API offers them. */
type SettingUp = {
  /** Why the league takes no change now, the API's. */
  changeRefusal: StatedRefusal | null;
  league: LeagueDto;
  start: CreateContestSetUpStartDto;
  type: CreateContestSetUpTypeDto;
};

/**
 * Set up, the one form (#3960): the chosen preset's rules and scoring to change, then the name,
 * which starts as the API suggests it for the chosen game, else for the start. It waits for the preset's rules, and for a contest made on
 * one game, for the games.
 */
export function CreateContestRulesSection({ sportEventId, templateId, ...settingUp }: SettingUp & { sportEventId: string; templateId: string }) {
  const eventQuery = useQuery(sportEventQueryOptions(sportEventId));
  const waiting = { error: displayString('page.contests.createLoadFailed'), loading: displayString('page.contests.createLoadingRules'), size: 'tile', testId: 'create-contest-rules' } as const;
  return (
    <QueryState {...waiting} query={eventQuery}>
      {(event) => <PresetState {...settingUp} event={event} templateId={templateId} waiting={waiting} />}
    </QueryState>
  );
}

/** The preset's own read, asked by the event's sport league and slots. */
function PresetState({ templateId, waiting, ...settingUp }: SettingUp & {
  event: SportEventDto;
  templateId: string;
  waiting: { error: string; loading: string; size: 'tile'; testId: string };
}) {
  const presetQuery = useQuery(contestTemplateChoiceQueryOptions(settingUp.event, templateId));
  return (
    <QueryState {...waiting} empty={waiting.error} isEmpty={(preset) => preset === null} query={presetQuery}>
      {(preset) => {
        if (preset === null) return null;
        if (!settingUp.type.needsGame) return <CreateContestForm {...settingUp} games={null} preset={preset} />;
        return (
          <SquaresGamesState leagueCode={settingUp.league.leagueCode} leagueId={settingUp.league.id} sportEventId={settingUp.event.id} templateId={templateId}>
            {(games) => <CreateContestForm {...settingUp} games={games} preset={preset} />}
          </SquaresGamesState>
        );
      }}
    </QueryState>
  );
}

/**
 * The game a contest is made on, for a format that needs one. It holds the contest's name too, drawn
 * with the name part: choosing a game proposes the API's name for it until the person types one (#4681).
 */
function gamePart(games: SquaresGames | null, name: string): ContestFormPart<{ sportEventRoundMatchGameId?: string }> {
  if (games === null) return contestFormPart({ shape: {}, values: {}, fields: () => [], said: () => ({}) });
  return contestFormPart({
    shape: { name: zCreateContestRequest.shape.name, sportEventRoundMatchGameId: zCreateContestRequest.shape.sportEventRoundMatchGameId.unwrap() },
    values: { name, sportEventRoundMatchGameId: games.defaultGameId },
    fields: (field) => [field.select('sportEventRoundMatchGameId', {
      label: displayString('page.contests.squaresGame'),
      helperText: displayString('page.contests.squaresGameHelp'),
      options: games.options,
      proposes: { field: 'name', from: games.options.map((game) => ({ when: game.value, value: game.suggestedName })) },
    })],
    said: (checked) => checked,
  });
}

/** The form itself, once all it starts from is there. */
function CreateContestForm({ changeRefusal, event, games, league, preset, start, type }: SettingUp & { event: SportEventDto; games: SquaresGames | null; preset: ContestConfigTemplateChoiceDto }) {
  const navigate = useNavigate();
  const [previewed, setPreviewed] = useState<Record<string, unknown> | null>(null);
  const vocabulary = sportVocabulary(event.sport);
  const startingGame = games?.options.find((option) => option.value === games.defaultGameId);
  const suggestedName = (startingGame ?? start).suggestedName;
  const game = gamePart(games, suggestedName);
  const setup = contestSetupPart({
    byeCountsAsWin: preset.byeCountsAsWin,
    configuration: preset.configuration,
    fixedEntryLimit: preset.fixedEntryLimit,
    games: start.games,
    rules: {
      limits: preset.rulesLimits,
      participant: vocabulary.participant,
      salaryCap: event.salaryCap,
      tierCount: start.tierSet?.tierCount ?? 0,
      tieredRosterChoices: start.tierSet?.tieredRosterChoices ?? [],
    },
    scoring: { contestFormat: preset.contestFormat, vocabulary },
  });
  const name = contestNamePart(suggestedName, setup);
  const form = joinFormParts(joinFormParts(game, setup), name);
  const typed = previewed === null ? null : form.read(previewed);
  return (
    <>
      <FormPage
        cancelTo={pathTo('createContest', { leagueCode: league.leagueCode })}
        check={{ label: displayString('page.contests.previewOpen'), opens: setPreviewed, refusal: refusalOf('PickPreviewRefusal', type.previewRefusal) }}
        creates={displayString('page.contests.createSubmit')}
        fields={(field) => [
          field.section({ title: displayString('page.contests.createRulesTitle'), help: displayString('page.contests.createRulesHelp'), step: 1 }, [...game.fields(field), ...setup.fields(field)]),
          field.section({ title: displayString('page.contests.createNameTitle'), help: displayString('page.contests.createNameHelp'), step: 2 }, name.fields(field)),
        ]}
        inSection
        offerTo={(offer) => buildRefusalOfferPath(offer, league.leagueCode)}
        refusal={changeRefusal}
        request={(checked) => {
          const { configuration, name: called, sportEventRoundMatchGameId } = form.said(checked);
          return {
            path: { id: league.id },
            body: {
              name: called,
              // The slots the contest covers are its start's own (#2020).
              sportEventIds: [event.id],
              contestType: type.contestType,
              sportEventRoundMatchGameId,
              templateId: preset.id,
              startingSlotId: start.startingSlotId,
              configuration,
            },
          };
        }}
        schema={z.object(form.shape)}
        testId="create-contest"
        then={({ contest }) => void navigate(pathTo('manageContest', { leagueCode: league.leagueCode, contestId: contest.id }))}
        title={displayString('page.contests.createSetUp')}
        values={form.values}
        write={createContestWrite}
      />
      {typed === null ? null : (
        <PickPreviewDialog
          configuration={typed.rules}
          contestName={typed.name}
          event={event}
          leagueId={league.id}
          onClose={() => setPreviewed(null)}
          open
          scoring={typed.scoring}
          tiebreaker={preset.tiebreaker}
        />
      )}
    </>
  );
}
