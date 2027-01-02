import { displayString } from '@poolmaster/contract/display-strings';
import { formatParticipantCount, sportVocabulary } from '@poolmaster/contract';
import { ChoiceCards, CountPeek, HelpTip, Notice, Row, Stack, Text, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import type { CreateContestSetUpResponse, CreateContestSetUpStartDto, CreateContestSetUpTypeDto } from '@/lib/api';
import { offeringParticipantsQueryOptions } from '../contest-offering-participants-query';
import { FORMAT_PARAM, PRESET_PARAM, STARTING_SLOT_PARAM, formatCards, presetCards, presetOpensOn } from './set-up-choices';

/**
 * Set up, the choices that decide the form (#3960): the formats the API offers on the event, then
 * the presets of the chosen one and what a contest of it covers. Each is kept in the address.
 */
export function CreateContestFormatSection({ leagueCode, leagueId, setUp, starts, type }: {
  leagueCode: string;
  leagueId: string;
  setUp: CreateContestSetUpResponse;
  /** Where a contest of the chosen preset can start. */
  starts: readonly CreateContestSetUpStartDto[];
  /** The chosen format; undefined until one is chosen. */
  type: CreateContestSetUpTypeDto | undefined;
}) {
  if (setUp.contestTypes.length === 0) {
    return <Notice data-testid="create-contest-no-formats">{displayString('page.contests.createSetupNoFormats')}</Notice>;
  }
  return (
    <>
      {type === undefined ? (
        <Row testId="create-contest-choose-format">
          <Text variant="meta">{displayString('page.contests.createSetupChooseFormat')}</Text>
          <HelpTip label={displayString('page.contests.createFormat')} testId="create-contest-format-help">{displayString('page.contests.createFormatHelp')}</HelpTip>
        </Row>
      ) : null}
      <ChoiceCards label={displayString('page.contests.createFormat')} opensOn="nothing" options={formatCards(setUp, leagueCode)} param={FORMAT_PARAM} testId="contest-format" />
      {type === undefined ? null : (
        <>
          <ChoiceCards label={displayString('page.contests.createStartFrom')} opensOn={presetOpensOn(type.presets)} options={presetCards(type.presets)} param={PRESET_PARAM} testId="contest-template" />
          <Covers event={setUp.event} leagueId={leagueId} starts={starts} />
        </>
      )}
    </>
  );
}

/**
 * The slots a contest of the chosen preset covers (#2020), as the API says them: one line when it
 * can start at one slot only, else a card for each slot it can start at. Under each, its dates and
 * how many it covers (#3453), which opens who they are.
 */
function Covers({ event, leagueId, starts }: { event: CreateContestSetUpResponse['event']; leagueId: string; starts: readonly CreateContestSetUpStartDto[] }) {
  const displayPreferences = useDisplayPreferences();
  const { participant } = sportVocabulary(event.sport);
  const datesOf = ({ endsAt, startsAt }: CreateContestSetUpStartDto): string | undefined => {
    if (startsAt === null) return undefined;
    const [first, last] = [startsAt, endsAt ?? startsAt].map((date) => formatDateDisplay(date, displayPreferences));
    return first === last ? first : displayString('word.dateRange', { first, last });
  };
  const countOf = ({ label, participantCount, seasonSlotIds }: CreateContestSetUpStartDto) => {
    const count = participantCount === null ? null : formatParticipantCount(participantCount, participant);
    return {
      count,
      nameOf: (covered: { name: string }) => covered.name,
      names: offeringParticipantsQueryOptions(leagueId, { seasonSlotIds, sportEventId: event.sportEventId }),
      title: displayString('page.contests.createCoversPeek', { count: count ?? '', covers: label }),
    };
  };
  const [only, ...others] = starts;
  if (others.length > 0) {
    return (
      <ChoiceCards
        label={displayString('page.contests.createCovers')}
        options={starts.map((start) => ({ value: start.startingSlotId, label: start.label, description: datesOf(start), count: countOf(start) }))}
        param={STARTING_SLOT_PARAM}
        testId="contest-covers"
      />
    );
  }
  return (
    <Stack gap="tight" testId="contest-covers">
      <Text as="div" variant="strong">{displayString('page.contests.createCovers')}</Text>
      <Text as="div">{only.label}</Text>
      <Text as="div" variant="caption">{datesOf(only)}</Text>
      <CountPeek {...countOf(only)} testId="contest-covers-count" />
    </Stack>
  );
}
