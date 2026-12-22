import { Directive, inject } from '@angular/core';
import { RevcoGameAssignment, RevcoTournamentRound, RevcoTournamentState } from '../models/event.models';
import { ScoringEventStateService } from '../service/scoring-event-state.service';
import {
  compareCourtStandings,
  courtExchangeCount,
  courtGameCount,
  courtPoolSizes,
  CourtStanding
} from './court-tournament-rules';
import { generateCourtAssignments, shuffleValues } from './court-tournament-scheduler';

interface CupidPairInput {
  man: string;
  woman: string;
}

const MEN_PAIRINGS: Array<[[number, number], [number, number]]> = [
  [[1, 4], [2, 3]],
  [[0, 2], [3, 4]],
  [[1, 3], [0, 4]],
  [[2, 4], [0, 1]],
  [[0, 3], [1, 2]]
];
const WOMEN_GAME_ORDER = [1, 3, 0, 4, 2];

@Directive()
export abstract class CourtTournamentPageBase {
  abstract readonly isCupidShuffle: boolean;
  readonly scoring = inject(ScoringEventStateService);
  readonly targets = [21, 21, 21];
  selectedRound = 0;
  courtCount = 2;
  menText = '';
  womenText = '';
  cupidPairs: CupidPairInput[] = [];
  pairsToAdd = 1;
  status = '';
  selectedChartPlayer: string | null = null;

  constructor() {
    const tournament = this.tournament;
    this.menText = tournament?.men.join('\n') ?? '';
    this.womenText = tournament?.women.join('\n') ?? '';
    this.cupidPairs = tournament?.men.map((man, index) => ({ man, woman: tournament.women[index] ?? '' })) ?? [];
    this.courtCount = tournament?.courtCount ?? 2;
    this.selectedRound = Math.max(0, (tournament?.rounds.length ?? 1) - 1);
  }

  get tournament(): RevcoTournamentState | null {
    return this.scoring.event?.revcoTournament ?? null;
  }

  get round(): RevcoTournamentRound | null {
    return this.tournament?.rounds[this.selectedRound] ?? null;
  }

  get isSeededPoolFormat(): boolean {
    return this.tournament?.format === 'seeded-pools';
  }

  get maxCupidPairs(): number {
    return 96;
  }

  get validCourtCounts(): number[] {
    const [men, women] = this.isCupidShuffle
      ? this.cupidPairNames()
      : [this.parseNames(this.menText), this.parseNames(this.womenText)];
    if (men.length !== women.length) return [];
    return Array.from({ length: Math.min(12, Math.floor(men.length / 5)) }, (_, index) => index + 1).filter(
      (count) => Math.floor(men.length / count) >= 5 && Math.ceil(men.length / count) <= 8
    );
  }

  async drawOpeningRound(): Promise<void> {
    if (!this.scoring.isAdmin || this.tournament?.rounds.length) return;
    const [men, women] = this.isCupidShuffle
      ? this.cupidPairNames()
      : [this.parseNames(this.menText), this.parseNames(this.womenText)];
    if (!this.validNames(men) || !this.validNames(women) || men.length !== women.length) {
      this.status = this.isCupidShuffle
        ? 'Enter both names for every team and use each name only once.'
        : 'Enter equal numbers of distinct men and women.';
      return;
    }
    if (!this.validCourtCounts.includes(this.courtCount)) {
      this.status = this.isCupidShuffle
        ? 'Choose a court count that creates pools of 5 to 8 teams.'
        : 'Choose a court count that creates pools of 5 to 8 men and 5 to 8 women.';
      return;
    }
    if (!this.scoring.event) return;
    const sizes = courtPoolSizes(men.length, this.courtCount);
    let offset = 0;
    const groups = sizes.map((size) => {
      const group: [string[], string[]] = [men.slice(offset, offset + size), women.slice(offset, offset + size)];
      offset += size;
      return group;
    });
    this.scoring.event.revcoTournament = {
      men,
      women,
      courtCount: this.courtCount,
      rounds: [this.newRound(groups)],
      updatedAt: null
    };
    this.selectedRound = 0;
    this.status = (await this.scoring.saveRevcoTournament()) ? 'Opening draw saved.' : 'The opening draw could not be saved.';
  }

  async saveScore(court: number, game: number, side: number, value: string): Promise<void> {
    const round = this.round;
    if (!round || !this.scoring.isAdmin || this.selectedRound !== (this.tournament?.rounds.length ?? 0) - 1) return;
    const score = value === '' ? null : Number(value);
    if (score !== null && (!Number.isInteger(score) || score < 0 || score > 99)) {
      this.status = 'Scores must be whole numbers from 0 to 99.';
      return;
    }
    round.scores[court][game][side] = score;
    const pair = round.scores[court][game];
    this.status = pair[0] !== null && pair[0] === pair[1] ? 'A tied score is not final.' : 'Saving score…';
    this.status = (await this.scoring.saveRevcoTournament()) ? 'Score saved.' : 'The score could not be saved.';
  }

  async advance(): Promise<void> {
    const tournament = this.tournament;
    const round = this.round;
    if (!tournament || !round || !this.complete(round) || this.selectedRound !== tournament.rounds.length - 1 || this.selectedRound >= 2) return;
    const groups = this.selectedRound === 1
      ? this.buildFinalRoundGroups(round)
      : this.buildRankedGroups(round);
    tournament.rounds.push(this.newRound(groups));
    this.selectedRound += 1;
    this.status = (await this.scoring.saveRevcoTournament()) ? `Round ${this.selectedRound + 1} assignments saved.` : 'The next round could not be saved.';
  }

  async reset(): Promise<void> {
    const tournamentName = this.isCupidShuffle ? 'Cupid Shuffle' : 'King & Queen';
    if (!this.scoring.isAdmin || !this.scoring.event || !confirm(`Reset the ${tournamentName} tournament and erase all scores?`)) return;
    this.scoring.event.revcoTournament = { men: [], women: [], courtCount: 2, rounds: [], updatedAt: null };
    this.menText = '';
    this.womenText = '';
    this.cupidPairs = [];
    this.selectedRound = 0;
    this.courtCount = 2;
    this.status = (await this.scoring.saveRevcoTournament()) ? 'Tournament reset.' : 'The tournament could not be reset.';
  }

  async returnToSetup(): Promise<void> {
    const tournament = this.tournament;
    if (!this.scoring.isAdmin || !tournament) return;
    const hasScores = tournament.rounds.some((round) =>
      round.scores.some((court) => court.some((score) => score.some((value) => value !== null)))
    );
    if (hasScores && !confirm('Returning to setup will erase all scores and round assignments. Names and the court count will be preserved. Continue?')) return;
    const previousRounds = tournament.rounds;
    const previousRound = this.selectedRound;
    const previousUpdatedAt = tournament.updatedAt;
    this.menText = tournament.men.join('\n');
    this.womenText = tournament.women.join('\n');
    this.cupidPairs = tournament.men.map((man, index) => ({ man, woman: tournament.women[index] ?? '' }));
    this.courtCount = tournament.courtCount;
    tournament.rounds = [];
    tournament.updatedAt = null;
    this.selectedRound = 0;
    if (await this.scoring.saveRevcoTournament()) {
      this.status = 'Returned to setup with the roster preserved.';
    } else {
      tournament.rounds = previousRounds;
      tournament.updatedAt = previousUpdatedAt;
      this.selectedRound = previousRound;
      this.status = 'The tournament could not be returned to setup.';
    }
  }

  standings(round: RevcoTournamentRound, court: number, sex: number): CourtStanding[] {
    const players = round.groups[court][sex].map((name, index) => ({
      name,
      wins: 0,
      losses: 0,
      differential: 0,
      pointsFor: 0,
      lot: this.isSeededPoolFormat
        ? (this.tournament?.men.indexOf(name) ?? index)
        : index * round.groups.length + court
    }));
    round.scores[court].forEach((score, gameIndex) => {
      if (!this.completeScore(score)) return;
      const assignment = this.game(round, court, gameIndex);
      const teams = sex === 0
        ? [assignment.teamAMen, assignment.teamBMen]
        : [assignment.teamAWomen, assignment.teamBWomen];
      for (let side = 0; side < teams.length; side += 1) {
        for (const playerIndex of teams[side]) {
          const player = players[playerIndex];
          const own = score[side] as number;
          const other = score[1 - side] as number;
          player.wins += Number(own > other);
          player.losses += Number(own < other);
          player.differential += own - other;
          player.pointsFor += own;
        }
      }
    });
    return players.sort(compareCourtStandings);
  }

  pairStandings(round: RevcoTournamentRound, court: number): CourtStanding[] {
    return this.standings(round, court, 0);
  }

  addCupidPairs(): void {
    const remaining = this.maxCupidPairs - this.cupidPairs.length;
    if (remaining <= 0) return;
    const count = Math.max(1, Math.min(remaining, Math.floor(this.pairsToAdd) || 1));
    this.cupidPairs = [...this.cupidPairs, ...Array.from({ length: count }, () => ({ man: '', woman: '' }))];
  }

  removeCupidPair(index: number): void {
    this.cupidPairs = this.cupidPairs.filter((_, pairIndex) => pairIndex !== index);
  }

  pairName(round: RevcoTournamentRound, court: number, index: number): string {
    return `${round.groups[court][0][index]} & ${round.groups[court][1][index]}`;
  }

  standingPairName(round: RevcoTournamentRound, court: number, standing: CourtStanding): string {
    const index = round.groups[court][0].indexOf(standing.name);
    return this.pairName(round, court, index);
  }

  game(round: RevcoTournamentRound, court: number, gameIndex: number): RevcoGameAssignment {
    const saved = round.assignments?.[court]?.[gameIndex];
    if (saved) return saved;
    const [teamAMen, teamBMen] = MEN_PAIRINGS[gameIndex];
    const womenGame = WOMEN_GAME_ORDER[gameIndex];
    const womenPairs = MEN_PAIRINGS[womenGame];
    const womenSide = gameIndex % 2;
    return {
      teamAMen,
      teamAWomen: womenPairs[womenSide],
      teamBMen,
      teamBWomen: womenPairs[1 - womenSide],
      workMan: gameIndex,
      workWoman: womenGame
    };
  }

  sittingPlayers(round: RevcoTournamentRound, court: number, gameIndex: number, sex: number): string[] {
    const assignment = this.game(round, court, gameIndex);
    const playing = sex === 0
      ? [...assignment.teamAMen, ...assignment.teamBMen]
      : [...assignment.teamAWomen, ...assignment.teamBWomen];
    const worker = sex === 0 ? assignment.workMan : assignment.workWoman;
    const secondWorker = sex === 0 ? assignment.secondWorkMan : assignment.secondWorkWoman;
    return round.groups[court][sex].filter(
      (_, index) => index !== worker && index !== secondWorker && !playing.includes(index)
    );
  }

  sittingPairNames(round: RevcoTournamentRound, court: number, gameIndex: number): string[] {
    return this.sittingPlayers(round, court, gameIndex, 0).map((name) => {
      const index = round.groups[court][0].indexOf(name);
      return this.pairName(round, court, index);
    });
  }

  get teammateChartPlayers(): string[] {
    return [...(this.tournament?.men ?? []), ...(this.tournament?.women ?? [])];
  }

  chartColumnLabel(name: string): string {
    return name.trim().split(/\s+/)[0] ?? '';
  }

  selectChartRow(player: string): void {
    this.selectedChartPlayer = this.selectedChartPlayer === player ? null : player;
  }

  teammateCount(left: string, right: string): number {
    if (!this.tournament || left === right) return 0;
    let count = 0;
    for (const round of this.tournament.rounds) {
      round.groups.forEach((_, court) => {
        round.scores[court].forEach((__, gameIndex) => {
          const assignment = this.game(round, court, gameIndex);
          const teamA = [
            ...assignment.teamAMen.map((index) => round.groups[court][0][index]),
            ...assignment.teamAWomen.map((index) => round.groups[court][1][index])
          ];
          const teamB = [
            ...assignment.teamBMen.map((index) => round.groups[court][0][index]),
            ...assignment.teamBWomen.map((index) => round.groups[court][1][index])
          ];
          if ((teamA.includes(left) && teamA.includes(right)) || (teamB.includes(left) && teamB.includes(right))) {
            count += 1;
          }
        });
      });
    }
    return count;
  }

  courtLabel(roundIndex: number, court: number): string {
    if (roundIndex === 0) return `Court ${court + 1} · Pool ${this.poolName(court)}`;
    if (roundIndex === 1) return `Court ${court + 1} · Tier ${court + 1}`;
    const finalNames = ['Gold', 'Silver', 'Bronze'];
    return `Court ${court + 1} · ${finalNames[court] ?? `Tier ${court + 1}`}`;
  }

  player(round: RevcoTournamentRound, court: number, sex: number, index: number): string {
    return round.groups[court][sex][index];
  }

  complete(round: RevcoTournamentRound): boolean { return round.scores.every((court) => court.every((score) => this.completeScore(score))); }
  completeScore(score: [number | null, number | null]): boolean { return score.every((value) => Number.isInteger(value) && (value as number) >= 0) && score[0] !== score[1]; }
  progress(round: RevcoTournamentRound): number { return round.scores.flat().filter((score) => this.completeScore(score)).length; }

  private buildRankedGroups(round: RevcoTournamentRound): Array<[string[], string[]]> {
    const groups = round.groups.map(() => [[], []] as [string[], string[]]);
    const sizes = round.groups.map((group) => group[0].length);
    for (let sex = 0; sex < 2; sex += 1) {
      const ranked = round.groups
        .flatMap((_, court) => this.standings(round, court, sex))
        .sort(compareCourtStandings);
      let offset = 0;
      for (let court = 0; court < sizes.length; court += 1) {
        groups[court][sex] = ranked.slice(offset, offset + sizes[court]).map((player) => player.name);
        offset += sizes[court];
      }
    }
    return groups;
  }

  private buildFinalRoundGroups(round: RevcoTournamentRound): Array<[string[], string[]]> {
    const groups = round.groups.map((group) => [group[0].slice(), group[1].slice()] as [string[], string[]]);
    if (groups.length < 2) return groups;
    for (let sex = 0; sex < 2; sex += 1) {
      const rankedCourts = round.groups.map((_, court) => this.standings(round, court, sex));
      const exchangeCounts = rankedCourts.slice(0, -1).map((ranked, court) =>
        courtExchangeCount(ranked.length, rankedCourts[court + 1].length)
      );
      for (let court = 0; court < rankedCourts.length; court += 1) {
        const ranked = rankedCourts[court];
        const promotedCount = court > 0 ? exchangeCounts[court - 1] : 0;
        const relegatedCount = court < rankedCourts.length - 1 ? exchangeCounts[court] : 0;
        const retained = ranked.slice(promotedCount, ranked.length - relegatedCount);
        const relegatedFromAbove = court > 0 ? rankedCourts[court - 1].slice(-promotedCount) : [];
        const promotedFromBelow = court < rankedCourts.length - 1
          ? rankedCourts[court + 1].slice(0, relegatedCount)
          : [];
        groups[court][sex] = [...relegatedFromAbove, ...retained, ...promotedFromBelow].map(
          (player) => player.name
        );
      }
    }
    return groups;
  }

  protected parseNames(value: string): string[] { return value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean); }
  protected cupidPairNames(): [string[], string[]] {
    const pairs = this.cupidPairs.map((pair) => ({ man: pair.man.trim(), woman: pair.woman.trim() }));
    if (pairs.some((pair) => !pair.man || !pair.woman)) return [[], []];
    return [pairs.map((pair) => pair.man), pairs.map((pair) => pair.woman)];
  }
  protected validNames(names: string[]): boolean { return names.length >= 5 && new Set(names.map((name) => name.toLowerCase())).size === names.length; }
  protected newRound(groups: Array<[string[], string[]]>): RevcoTournamentRound {
    const shuffledGroups = groups.map((court) => {
      if (!this.isCupidShuffle) return [shuffleValues(court[0]), shuffleValues(court[1])] as [string[], string[]];
      const order = shuffleValues(Array.from({ length: court[0].length }, (_, index) => index));
      return [order.map((index) => court[0][index]), order.map((index) => court[1][index])] as [string[], string[]];
    });
    return {
      groups: shuffledGroups,
      assignments: shuffledGroups.map((group) => this.generateAssignments(group[0].length)),
      scores: shuffledGroups.map((group) =>
        Array.from({ length: courtGameCount(group[0].length, this.isSeededPoolFormat) }, () =>
          [null, null] as [number | null, number | null]
        )
      )
    };
  }

  private generateAssignments(size: number): RevcoGameAssignment[] {
    return generateCourtAssignments(size, this.isCupidShuffle, this.isSeededPoolFormat);
  }

  private poolName(index: number): string {
    return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  }
}
