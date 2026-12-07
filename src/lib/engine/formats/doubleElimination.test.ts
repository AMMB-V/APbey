import { describe, expect, it } from 'vitest';
import { generateDoubleElimination } from './doubleElimination';
import { Participant } from '../../../types/tournament';

function participant(id: string, seed: number): Participant {
  return {
    id,
    tournamentId: 'tournament-1',
    displayName: `Blader ${seed}`,
    seed,
    checkedIn: true,
    inspected: true,
    status: 'registered',
  };
}

describe('generateDoubleElimination', () => {
  it('connects winners and losers brackets for a full eight-player bracket', () => {
    const result = generateDoubleElimination(
      'tournament-1',
      'stage-1',
      Array.from({ length: 8 }, (_, index) => participant(`p${index + 1}`, index + 1))
    );

    const winnersRounds = result.rounds.filter((round) => round.bracket === 'winners');
    const losersRounds = result.rounds.filter((round) => round.bracket === 'losers');
    const winnersMatches = result.matches.filter((match) =>
      winnersRounds.some((round) => round.id === match.roundId)
    );
    const losersMatches = result.matches.filter((match) =>
      losersRounds.some((round) => round.id === match.roundId)
    );

    expect(winnersRounds).toHaveLength(3);
    expect(losersRounds).toHaveLength(4);
    expect(losersMatches).toHaveLength(6);
    expect(winnersMatches.filter((match) => match.nextMatchLoserId)).toHaveLength(7);
    const lastLosersRoundId = losersRounds[losersRounds.length - 1]?.id;
    expect(losersMatches.every((match) => match.nextMatchWinnerId || match.roundId === lastLosersRoundId)).toBe(true);

    const grandFinal = result.matches.find((match) => match.position === 1 && match.roundId ===
      result.rounds.find((round) => round.bracket === 'grand_final')?.id);
    expect(grandFinal).toBeDefined();
    expect(winnersMatches.find((match) => match.nextMatchWinnerId === grandFinal?.id)).toBeDefined();
    expect(losersMatches.find((match) => match.nextMatchWinnerId === grandFinal?.id)).toBeDefined();
  });

  it('creates a reset match only when requested', () => {
    const participants = [1, 2, 3, 4].map((seed) => participant(`p${seed}`, seed));
    const withoutReset = generateDoubleElimination('tournament-1', 'stage-1', participants, {
      grandFinalReset: false,
    });
    const withReset = generateDoubleElimination('tournament-1', 'stage-1', participants, {
      grandFinalReset: true,
    });

    const withoutResetFinalRoundId = withoutReset.rounds[withoutReset.rounds.length - 1]?.id;
    const withResetFinalRoundId = withReset.rounds[withReset.rounds.length - 1]?.id;
    expect(withoutReset.matches.filter((match) => match.roundId === withoutResetFinalRoundId)).toHaveLength(1);
    expect(withReset.matches.filter((match) => match.roundId === withResetFinalRoundId)).toHaveLength(2);

    const noGrandFinal = generateDoubleElimination('tournament-1', 'stage-1', participants, {
      grandFinalType: 'none',
    });
    expect(noGrandFinal.rounds.some((r) => r.bracket === 'grand_final')).toBe(false);

    const oneMatchGF = generateDoubleElimination('tournament-1', 'stage-1', participants, {
      grandFinalType: 'one_match',
    });
    const oneMatchGFRound = oneMatchGF.rounds.find((r) => r.bracket === 'grand_final');
    expect(oneMatchGFRound).toBeDefined();
    expect(oneMatchGF.matches.filter((m) => m.roundId === oneMatchGFRound?.id)).toHaveLength(1);

    const twoMatchGF = generateDoubleElimination('tournament-1', 'stage-1', participants, {
      grandFinalType: 'one_or_two_matches',
    });
    const twoMatchGFRound = twoMatchGF.rounds.find((r) => r.bracket === 'grand_final');
    expect(twoMatchGFRound).toBeDefined();
    expect(twoMatchGF.matches.filter((m) => m.roundId === twoMatchGFRound?.id)).toHaveLength(2);
  });

  it.each([2, 3, 5, 6, 8, 12])('keeps every non-final loss connected for %i players', (size) => {
    const result = generateDoubleElimination(
      'tournament-1',
      'stage-1',
      Array.from({ length: size }, (_, index) => participant(`p${index + 1}`, index + 1))
    );
    const winnersRounds = result.rounds.filter((round) => round.bracket === 'winners');
    const losersRounds = result.rounds.filter((round) => round.bracket === 'losers');
    const winnersMatches = result.matches.filter((match) =>
      winnersRounds.some((round) => round.id === match.roundId)
    );
    const lastLosersRoundId = losersRounds[losersRounds.length - 1]?.id;

    expect(winnersMatches
      .filter((match) => match.roundId !== winnersRounds[winnersRounds.length - 1]?.id)
      .every((match) => match.nextMatchLoserId)).toBe(true);
    expect(winnersMatches
      .filter((match) => match.roundId === winnersRounds[winnersRounds.length - 1]?.id)
      .every((match) => match.nextMatchLoserId)).toBe(true);
    expect(result.matches
      .filter((match) => losersRounds.some((round) => round.id === match.roundId))
      .every((match) => match.nextMatchWinnerId || match.roundId === lastLosersRoundId)).toBe(true);
  });

  it.each([3, 5, 6, 7])('avoids deadlocked pending matches for %i players', (size) => {
    const result = generateDoubleElimination(
      'tournament-1',
      'stage-1',
      Array.from({ length: size }, (_, index) => participant(`p${index + 1}`, index + 1))
    );

    // Any match whose incoming feeders are all already completed, but is missing
    // one or both participants, must NOT remain pending (which would deadlock the bracket)
    for (const match of result.matches) {
      const incomingFeeders = result.matches.filter(
        (m) => m.nextMatchWinnerId === match.id || m.nextMatchLoserId === match.id
      );
      if (incomingFeeders.length > 0 && incomingFeeders.every((f) => f.status === 'completed')) {
        const hasBoth = match.participant1Id !== null && match.participant2Id !== null;
        if (!hasBoth) {
          expect(match.status).toBe('completed');
          expect(match.isBye).toBe(true);
        }
      }
    }
  });

  it.each([4, 8, 12, 16])('never gives a match more than two incoming feeds for %i players', (size) => {
    const result = generateDoubleElimination(
      'tournament-1',
      'stage-1',
      Array.from({ length: size }, (_, index) => participant(`p${index + 1}`, index + 1))
    );

    for (const match of result.matches) {
      const incoming = result.matches.filter((source) =>
        source.nextMatchWinnerId === match.id || source.nextMatchLoserId === match.id
      );
      expect(incoming.length).toBeLessThanOrEqual(2);
    }
  });

  it('injects second-round winners-bracket losses into LB2 for eight players', () => {
    const result = generateDoubleElimination(
      'tournament-1', 'stage-1', Array.from({ length: 8 }, (_, index) => participant(`p${index + 1}`, index + 1))
    );
    const winnersRounds = result.rounds.filter((round) => round.bracket === 'winners');
    const losersRounds = result.rounds.filter((round) => round.bracket === 'losers');
    const wb2 = winnersRounds.find((round) => round.number === 2)!;
    const lb2 = losersRounds.find((round) => round.number === 2)!;

    expect(result.matches
      .filter((match) => match.roundId === wb2.id)
      .every((match) => result.matches.find((target) => target.id === match.nextMatchLoserId)?.roundId === lb2.id)
    ).toBe(true);
  });
});
