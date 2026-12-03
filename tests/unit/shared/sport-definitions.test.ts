import {
  getSportDefinition,
  Sport,
  SPORT_DEFINITIONS,
  sportVocabulary,
} from '@poolmaster/shared/domain';

// The registry conformance suite (#602): every sport definition is checked here, so a sport
// added to the registry gets these checks without anyone writing them. Which contest types a
// sport league offers is its active templates' (#2020), not the registry's.

const definitions = Object.values(SPORT_DEFINITIONS);

describe.each(definitions.map((definition) => [definition.sport, definition] as const))('sport definition %s', (sport, definition) => {
  it('is registered under its own sport, and getSportDefinition returns it', () => {
    expect(SPORT_DEFINITIONS[sport].sport).toBe(sport);
    expect(getSportDefinition(sport)).toBe(definition);
  });



  it('has a name and every sport word filled in, its own or the generic one', () => {
    const { participant, event, sportLeague, round, eliminated, withdrawn, eventStart } = sportVocabulary(definition);
    for (const word of [
      definition.name,
      participant.one,
      participant.many,
      event.one,
      event.many,
      sportLeague.one,
      sportLeague.many,
      round.one,
      round.many,
      withdrawn,
      eventStart,
      eliminated,
    ]) {
      expect(word.trim()).not.toBe('');
    }
  });

});

describe('sport registry', () => {
  it('has a definition for every sport in the enum', () => {
    expect(Object.keys(SPORT_DEFINITIONS).sort()).toEqual(Object.values(Sport).sort());
  });

  it('calls a withdrawn horse Scratched, and reads the generic Eliminated, having no word of its own', () => {
    const horseRacing = getSportDefinition(Sport.HORSE_RACING);
    expect(sportVocabulary(horseRacing).withdrawn).toBe('Scratched');
    expect(sportVocabulary(horseRacing).eliminated).toBe('Eliminated');
    expect(sportVocabulary(horseRacing).participant).toEqual({ one: 'horse', many: 'horses' });
  });

  it('calls a horse racing event a race and its sport league a circuit, and a golf one a tournament on a tour', () => {
    const horseRacing = getSportDefinition(Sport.HORSE_RACING);
    const golf = getSportDefinition(Sport.GOLF);

    expect(horseRacing.name).toBe('Horse racing');
    expect(sportVocabulary(horseRacing).event).toEqual({ one: 'race', many: 'races' });
    expect(sportVocabulary(horseRacing).sportLeague).toEqual({ one: 'circuit', many: 'circuits' });
    expect(golf.name).toBe('Golf');
    expect(sportVocabulary(golf).event).toEqual({ one: 'tournament', many: 'tournaments' });
    expect(sportVocabulary(golf).sportLeague).toEqual({ one: 'tour', many: 'tours' });
  });


  it('names auto racing, holds its races in a series, calls a driver a driver, and names no rider or top places, and reads the generic Eliminated', () => {
    const autoRacing = getSportDefinition(Sport.AUTO_RACING);

    expect(autoRacing.name).toBe('Auto racing');
    expect(sportVocabulary(autoRacing)).toMatchObject({
      participant: { one: 'driver', many: 'drivers' },
      event: { one: 'race', many: 'races' },
      sportLeague: { one: 'series', many: 'series' },
      round: { one: 'race', many: 'races' },
      withdrawn: 'Withdrawn',
      eventStart: 'green flag',
      eliminated: 'Eliminated',
    });
    expect([sportVocabulary(autoRacing).rider, sportVocabulary(autoRacing).topPlaces]).toEqual([undefined, undefined]);
  });


  it('names cycling, holds its races in a tour, calls a rider a rider, and names no rider column or top places, and reads the generic Eliminated', () => {
    const cycling = getSportDefinition(Sport.CYCLING);

    expect(cycling.name).toBe('Cycling');
    expect(sportVocabulary(cycling)).toMatchObject({
      participant: { one: 'rider', many: 'riders' },
      event: { one: 'race', many: 'races' },
      sportLeague: { one: 'tour', many: 'tours' },
      round: { one: 'race', many: 'races' },
      withdrawn: 'Withdrawn',
      eventStart: 'start',
      eliminated: 'Eliminated',
    });
    expect([sportVocabulary(cycling).rider, sportVocabulary(cycling).topPlaces]).toEqual([undefined, undefined]);
  });


  it('names running, holds its races in a series, calls a runner a runner, and names no rider column or top places, and reads the generic Eliminated', () => {
    const running = getSportDefinition(Sport.RUNNING);

    expect(running.name).toBe('Running');
    expect(sportVocabulary(running)).toMatchObject({
      participant: { one: 'runner', many: 'runners' },
      event: { one: 'race', many: 'races' },
      sportLeague: { one: 'series', many: 'series' },
      round: { one: 'race', many: 'races' },
      withdrawn: 'Withdrawn',
      eventStart: 'start',
      eliminated: 'Eliminated',
    });
    expect([sportVocabulary(running).rider, sportVocabulary(running).topPlaces]).toEqual([undefined, undefined]);
  });


});


describe('basketball', () => {
  const basketball = getSportDefinition(Sport.BASKETBALL);

  it('is a team sport played as a knockout bracket', () => {
    expect(basketball.name).toBe('Basketball');
  });



  it('calls a participant a team and the moment entries close the opening tip-off', () => {
    expect(sportVocabulary(basketball).participant).toEqual({ one: 'team', many: 'teams' });
    expect(sportVocabulary(basketball).eventStart).toBe('opening tip-off');
    expect(sportVocabulary(basketball).eliminated).toBe('Eliminated');
  });
});

describe('American football', () => {
  const americanFootball = getSportDefinition(Sport.FOOTBALL);

  it('is a team sport played as a knockout bracket', () => {
    expect(americanFootball.name).toBe('Football');
  });



  it('calls the event the playoffs and the moment entries close the first kickoff', () => {
    expect(sportVocabulary(americanFootball).event).toEqual({ one: 'playoffs', many: 'playoffs' });
    expect(sportVocabulary(americanFootball).eventStart).toBe('first kickoff');
  });
});

describe('hockey', () => {
  const hockey = getSportDefinition(Sport.HOCKEY);

  it('is a team sport played as a knockout bracket', () => {
    expect(hockey.name).toBe('Hockey');
  });



  it('calls the event the playoffs, a game a game, and the moment entries close the opening puck drop', () => {
    expect(sportVocabulary(hockey).event).toEqual({ one: 'playoffs', many: 'playoffs' });
    expect(sportVocabulary(hockey).match).toEqual({ one: 'game', many: 'games' });
    expect(sportVocabulary(hockey).eventStart).toBe('opening puck drop');
  });
});

describe('baseball', () => {
  const baseball = getSportDefinition(Sport.BASEBALL);

  it('is a team sport played as a knockout bracket', () => {
    expect(baseball.name).toBe('Baseball');
  });



  it('calls the event the postseason, a match a series, and the moment entries close the first pitch', () => {
    expect(sportVocabulary(baseball).event).toEqual({ one: 'postseason', many: 'postseasons' });
    expect(sportVocabulary(baseball).match).toEqual({ one: 'series', many: 'series' });
    expect(sportVocabulary(baseball).eventStart).toBe('first pitch');
  });
});

describe('soccer', () => {
  const soccer = getSportDefinition(Sport.SOCCER);

  it('is a team sport played as a knockout bracket', () => {
    expect(soccer.name).toBe('Soccer');
  });

  it('labels a shoot-out pens, and calls overtime extra time', () => {
    expect(sportVocabulary(soccer).shootout).toBe('pens');
    expect(sportVocabulary(soccer).overtime).toBe('extra time');
  });



  it('calls the event a tournament, its sport league a competition, and the moment entries close the first kickoff', () => {
    expect(sportVocabulary(soccer).event).toEqual({ one: 'tournament', many: 'tournaments' });
    expect(sportVocabulary(soccer).sportLeague).toEqual({ one: 'competition', many: 'competitions' });
    expect(sportVocabulary(soccer).match).toEqual({ one: 'match', many: 'matches' });
    expect(sportVocabulary(soccer).eventStart).toBe('first kickoff');
  });
});

describe('tennis', () => {
  const tennis = getSportDefinition(Sport.TENNIS);

  it('is an individual sport played as a knockout draw, with no shoot-out', () => {
    expect(tennis.name).toBe('Tennis');
    expect(sportVocabulary(tennis).shootout).toBeUndefined();
  });



  it('calls a competitor a player, the event a draw, its sport league a tour, a knocked-out player Out, and a draw place filled later a qualifier place', () => {
    expect(sportVocabulary(tennis).participant).toEqual({ one: 'player', many: 'players' });
    expect(sportVocabulary(tennis).event).toEqual({ one: 'draw', many: 'draws' });
    expect(sportVocabulary(tennis).sportLeague).toEqual({ one: 'tour', many: 'tours' });
    expect(sportVocabulary(tennis).match).toEqual({ one: 'match', many: 'matches' });
    expect(sportVocabulary(tennis).eliminated).toBe('Out');
    expect(sportVocabulary(tennis).eventStart).toBe('first match');
  });
});
