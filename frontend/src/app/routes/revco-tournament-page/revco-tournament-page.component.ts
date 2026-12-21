import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RevcoGameAssignment, RevcoTournamentRound, RevcoTournamentState } from '../../models/event.models';
import { ScoringEventStateService } from '../../service/scoring-event-state.service';

interface Standing {
  name: string;
  wins: number;
  losses: number;
  differential: number;
  pointsFor: number;
  lot: number;
}

interface GenderSchedule {
  pairings: Array<[[number, number], [number, number]]>;
  workers: number[];
}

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

@Component({
  selector: 'app-revco-tournament-page',
  standalone: true,
  host: { '[class.public-view]': '!scoring.isAdmin' },
  imports: [FormsModule],
  templateUrl: './revco-tournament-page.component.html',
  styleUrl: './revco-tournament-page.component.scss'
})
export class RevcoTournamentPageComponent {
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

  get isCupidShuffle(): boolean {
    return this.scoring.event?.type === 'cupid-shuffle';
  }

  get round(): RevcoTournamentRound | null {
    return this.tournament?.rounds[this.selectedRound] ?? null;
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
    const sizes = this.poolSizes(men.length, this.courtCount);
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

  standings(round: RevcoTournamentRound, court: number, sex: number): Standing[] {
    const players = round.groups[court][sex].map((name, index) => ({
      name,
      wins: 0,
      losses: 0,
      differential: 0,
      pointsFor: 0,
      lot: index * round.groups.length + court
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
    return players.sort((left, right) => this.compare(left, right));
  }

  pairStandings(round: RevcoTournamentRound, court: number): Standing[] {
    return this.standings(round, court, 0);
  }

  addCupidPairs(): void {
    const remaining = 96 - this.cupidPairs.length;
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

  standingPairName(round: RevcoTournamentRound, court: number, standing: Standing): string {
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

  private compare(left: Standing, right: Standing): number { return right.wins - left.wins || right.differential - left.differential || right.pointsFor - left.pointsFor || left.lot - right.lot; }
  private buildRankedGroups(round: RevcoTournamentRound): Array<[string[], string[]]> {
    const groups = round.groups.map(() => [[], []] as [string[], string[]]);
    const sizes = round.groups.map((group) => group[0].length);
    for (let sex = 0; sex < 2; sex += 1) {
      const ranked = round.groups
        .flatMap((_, court) => this.standings(round, court, sex))
        .sort((left, right) => this.compare(left, right));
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
        ranked.length === 8 && rankedCourts[court + 1].length === 8 ? 3 : 2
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

  private parseNames(value: string): string[] { return value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean); }
  private cupidPairNames(): [string[], string[]] {
    const pairs = this.cupidPairs.map((pair) => ({ man: pair.man.trim(), woman: pair.woman.trim() }));
    if (pairs.some((pair) => !pair.man || !pair.woman)) return [[], []];
    return [pairs.map((pair) => pair.man), pairs.map((pair) => pair.woman)];
  }
  private validNames(names: string[]): boolean { return names.length >= 5 && new Set(names.map((name) => name.toLowerCase())).size === names.length; }
  private shuffle<T>(values: T[]): T[] { const copy = [...values]; for (let i = copy.length - 1; i > 0; i -= 1) { const j = Math.floor(Math.random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy; }
  private newRound(groups: Array<[string[], string[]]>): RevcoTournamentRound {
    const shuffledGroups = groups.map((court) => {
      if (!this.isCupidShuffle) return [this.shuffle(court[0]), this.shuffle(court[1])] as [string[], string[]];
      const order = this.shuffle(Array.from({ length: court[0].length }, (_, index) => index));
      return [order.map((index) => court[0][index]), order.map((index) => court[1][index])] as [string[], string[]];
    });
    return {
      groups: shuffledGroups,
      assignments: shuffledGroups.map((group) => this.generateAssignments(group[0].length)),
      scores: shuffledGroups.map((group) =>
        Array.from({ length: group[0].length === 8 ? 10 : group[0].length }, () =>
          [null, null] as [number | null, number | null]
        )
      )
    };
  }

  private generateAssignments(size: number): RevcoGameAssignment[] {
    if (this.isCupidShuffle) return this.generateCupidAssignments(size);
    let best: RevcoGameAssignment[] | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const menOrder = this.shuffle(Array.from({ length: size }, (_, index) => String(index))).map(Number);
      const womenOrder = this.shuffle(Array.from({ length: size }, (_, index) => String(index))).map(Number);
      const menSchedule = this.genderSchedule(menOrder);
      const womenSchedule = this.genderSchedule(womenOrder);
      if (!menSchedule || !womenSchedule) continue;
      for (let alignment = 0; alignment < 80; alignment += 1) {
        const candidate = menSchedule.pairings.map((menPairing, game) => {
          const womenPairing = [...womenSchedule.pairings[game]] as [[number, number], [number, number]];
          if (Math.random() < 0.5) womenPairing.reverse();
          return {
            teamAMen: menPairing[0],
            teamAWomen: womenPairing[0],
            teamBMen: menPairing[1],
            teamBWomen: womenPairing[1],
            workMan: menSchedule.workers[game],
            workWoman: womenSchedule.workers[game]
          };
        });
        const score = this.assignmentDiversity(candidate);
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
    }
    if (!best) throw new Error(`Unable to generate a valid ${size}-player schedule.`);
    return best;
  }

  private generateCupidAssignments(size: number): RevcoGameAssignment[] {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const order = this.shuffle(Array.from({ length: size }, (_, index) => index));
      const schedule = this.genderSchedule(order);
      if (!schedule) continue;
      const secondWorkers = size >= 7 ? this.secondWorkers(schedule) : null;
      if (size >= 7 && !secondWorkers) continue;
      return schedule.pairings.map((pairing, game) => ({
        teamAMen: pairing[0],
        teamAWomen: pairing[0],
        teamBMen: pairing[1],
        teamBWomen: pairing[1],
        workMan: schedule.workers[game],
        workWoman: schedule.workers[game],
        ...(secondWorkers
          ? { secondWorkMan: secondWorkers[game], secondWorkWoman: secondWorkers[game] }
          : {})
      }));
    }
    throw new Error(`Unable to generate a valid ${size}-pair schedule.`);
  }

  private secondWorkers(schedule: GenderSchedule): number[] | null {
    const size = Math.max(...schedule.workers) + 1;
    const initialCounts = Array.from({ length: size }, () => 0);
    schedule.workers.forEach((worker) => initialCounts[worker] += 1);
    const totalWorkAssignments = schedule.pairings.length * 2;
    const baseTarget = Math.floor(totalWorkAssignments / size);
    const higherTargetCount = totalWorkAssignments % size;

    for (let attempt = 0; attempt < 80; attempt += 1) {
      const higherTargets = new Set(this.shuffle(Array.from({ length: size }, (_, index) => index)).slice(0, higherTargetCount));
      const remaining = initialCounts.map(
        (count, index) => baseTarget + Number(higherTargets.has(index)) - count
      );
      if (remaining.some((count) => count < 0)) continue;
      const result = Array.from({ length: schedule.pairings.length }, () => -1);
      const search = (game: number): boolean => {
        if (game === schedule.pairings.length) return remaining.every((count) => count === 0);
        const unavailable = new Set([
          ...schedule.pairings[game][0],
          ...schedule.pairings[game][1],
          schedule.workers[game]
        ]);
        const candidates = this.shuffle(Array.from({ length: size }, (_, index) => index))
          .filter((index) => !unavailable.has(index) && remaining[index] > 0)
          .sort((left, right) => remaining[right] - remaining[left]);
        for (const candidate of candidates) {
          result[game] = candidate;
          remaining[candidate] -= 1;
          if (search(game + 1)) return true;
          remaining[candidate] += 1;
        }
        result[game] = -1;
        return false;
      };
      if (search(0)) return result;
    }
    return null;
  }

  private genderSchedule(order: number[]): GenderSchedule | null {
    const pairings = this.uniquePartnerPairings(order);
    if (!pairings) return null;
    if (order.length !== 8) return { pairings, workers: order };

    const usedPartners = new Set(pairings.flatMap((game) => game.map((pair) => this.partnerKey(pair))));
    const extraPlayers = this.shuffle(order);
    const firstPlayers = extraPlayers.slice(0, 4);
    const secondPlayers = extraPlayers.slice(4);
    const firstPairing = this.unusedPairing(firstPlayers, usedPartners);
    if (!firstPairing) return null;
    firstPairing.forEach((pair) => usedPartners.add(this.partnerKey(pair)));
    const secondPairing = this.unusedPairing(secondPlayers, usedPartners);
    if (!secondPairing) return null;

    return {
      pairings: [...pairings, firstPairing, secondPairing],
      workers: [...order, this.shuffle(secondPlayers)[0], this.shuffle(firstPlayers)[0]]
    };
  }

  private unusedPairing(
    players: number[],
    usedPartners: Set<string>
  ): [[number, number], [number, number]] | null {
    const options: Array<[[number, number], [number, number]]> = this.shufflePairings([
      [[players[0], players[1]], [players[2], players[3]]],
      [[players[0], players[2]], [players[1], players[3]]],
      [[players[0], players[3]], [players[1], players[2]]]
    ]);
    return options.find((option) => option.every((pair) => !usedPartners.has(this.partnerKey(pair)))) ?? null;
  }

  private partnerKey(pair: [number, number]): string {
    return [...pair].sort((left, right) => left - right).join(':');
  }

  private uniquePartnerPairings(order: number[]): Array<[[number, number], [number, number]]> | null {
    const used = new Set<string>();
    const result: Array<[[number, number], [number, number]]> = [];
    const search = (game: number): boolean => {
      if (game === order.length) return true;
      const players = [1, 2, 3, 4].map((offset) => order[(game + offset) % order.length]);
      const options: Array<[[number, number], [number, number]]> = this.shufflePairings([
        [[players[0], players[1]], [players[2], players[3]]],
        [[players[0], players[2]], [players[1], players[3]]],
        [[players[0], players[3]], [players[1], players[2]]]
      ]);
      for (const option of options) {
        const keys = option.map((pair) => [...pair].sort((a, b) => a - b).join(':'));
        if (keys.some((key) => used.has(key))) continue;
        keys.forEach((key) => used.add(key));
        result.push(option);
        if (search(game + 1)) return true;
        result.pop();
        keys.forEach((key) => used.delete(key));
      }
      return false;
    };
    return search(0) ? result : null;
  }

  private shufflePairings(
    values: Array<[[number, number], [number, number]]>
  ): Array<[[number, number], [number, number]]> {
    const copy = [...values];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const other = Math.floor(Math.random() * (index + 1));
      [copy[index], copy[other]] = [copy[other], copy[index]];
    }
    return copy;
  }

  private assignmentDiversity(assignments: RevcoGameAssignment[]): number {
    const teammateCounts = new Map<string, number>();
    const opponentCounts = new Map<string, number>();
    const count = (map: Map<string, number>, left: string, right: string) => {
      const key = [left, right].sort().join(':');
      map.set(key, (map.get(key) ?? 0) + 1);
    };
    for (const game of assignments) {
      const teamA = [...game.teamAMen.map((id) => `m${id}`), ...game.teamAWomen.map((id) => `w${id}`)];
      const teamB = [...game.teamBMen.map((id) => `m${id}`), ...game.teamBWomen.map((id) => `w${id}`)];
      for (const team of [teamA, teamB]) {
        for (let left = 0; left < team.length; left += 1) {
          for (let right = left + 1; right < team.length; right += 1) count(teammateCounts, team[left], team[right]);
        }
      }
      for (const left of teamA) for (const right of teamB) count(opponentCounts, left, right);
    }
    const repeats = (counts: Map<string, number>) =>
      [...counts.values()].reduce((total, value) => total + Math.max(0, value - 1) ** 2, 0);
    return -(repeats(teammateCounts) * 10 + repeats(opponentCounts));
  }

  private poolSizes(playerCount: number, courtCount: number): number[] {
    const base = Math.floor(playerCount / courtCount);
    const remainder = playerCount % courtCount;
    return Array.from({ length: courtCount }, (_, index) => base + Number(index < remainder));
  }

  private poolName(index: number): string {
    return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  }
}
