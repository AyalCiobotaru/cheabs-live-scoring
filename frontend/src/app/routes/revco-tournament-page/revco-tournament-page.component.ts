import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RevcoTournamentRound, RevcoTournamentState } from '../../models/event.models';
import { ScoringEventStateService } from '../../service/scoring-event-state.service';

interface Standing {
  name: string;
  wins: number;
  losses: number;
  differential: number;
  pointsFor: number;
  lot: number;
}

interface GameAssignment {
  teamAMen: [number, number];
  teamAWomen: [number, number];
  teamBMen: [number, number];
  teamBWomen: [number, number];
  workMan: number;
  workWoman: number;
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
  imports: [FormsModule],
  templateUrl: './revco-tournament-page.component.html',
  styleUrl: './revco-tournament-page.component.scss'
})
export class RevcoTournamentPageComponent {
  readonly scoring = inject(ScoringEventStateService);
  readonly targets = [21, 21, 21];
  readonly courtLabels = [
    ['Court 1 · Pool A', 'Court 2 · Pool B'],
    ['Court 1 · Upper', 'Court 2 · Lower'],
    ['Court 1 · Gold', 'Court 2 · Silver']
  ];
  selectedRound = 0;
  menText = '';
  womenText = '';
  status = '';

  constructor() {
    const tournament = this.tournament;
    this.menText = tournament?.men.join('\n') ?? '';
    this.womenText = tournament?.women.join('\n') ?? '';
    this.selectedRound = Math.max(0, (tournament?.rounds.length ?? 1) - 1);
  }

  get tournament(): RevcoTournamentState | null {
    return this.scoring.event?.revcoTournament ?? null;
  }

  get round(): RevcoTournamentRound | null {
    return this.tournament?.rounds[this.selectedRound] ?? null;
  }

  async drawOpeningRound(): Promise<void> {
    if (!this.scoring.isAdmin || this.tournament?.rounds.length) return;
    const men = this.parseNames(this.menText);
    const women = this.parseNames(this.womenText);
    if (!this.validNames(men) || !this.validNames(women)) {
      this.status = 'Enter 10 distinct names in each list, one name per line.';
      return;
    }
    if (!this.scoring.event) return;
    this.scoring.event.revcoTournament = {
      men,
      women,
      rounds: [
        this.newRound([
          [men.slice(0, 5), women.slice(0, 5)],
          [men.slice(5), women.slice(5)]
        ])
      ],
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
    const groups: [[string[], string[]], [string[], string[]]] = [[[], []], [[], []]];
    for (let sex = 0; sex < 2; sex += 1) {
      const a = this.standings(round, 0, sex);
      const b = this.standings(round, 1, sex);
      if (this.selectedRound === 0) {
        const thirds = [a[2], b[2]].sort((left, right) => this.compare(left, right));
        groups[0][sex] = [...a.slice(0, 2), ...b.slice(0, 2), thirds[0]].map((player) => player.name);
        groups[1][sex] = [...a.slice(3), ...b.slice(3), thirds[1]].map((player) => player.name);
      } else {
        groups[0][sex] = [...a.slice(0, 3), ...b.slice(0, 2)].map((player) => player.name);
        groups[1][sex] = [...a.slice(3), ...b.slice(2)].map((player) => player.name);
      }
    }
    tournament.rounds.push(this.newRound(groups));
    this.selectedRound += 1;
    this.status = (await this.scoring.saveRevcoTournament()) ? `Round ${this.selectedRound + 1} assignments saved.` : 'The next round could not be saved.';
  }

  async reset(): Promise<void> {
    if (!this.scoring.isAdmin || !this.scoring.event || !confirm('Reset the King & Queen tournament and erase all scores?')) return;
    this.scoring.event.revcoTournament = { men: [], women: [], rounds: [], updatedAt: null };
    this.menText = '';
    this.womenText = '';
    this.selectedRound = 0;
    this.status = (await this.scoring.saveRevcoTournament()) ? 'Tournament reset.' : 'The tournament could not be reset.';
  }

  standings(round: RevcoTournamentRound, court: number, sex: number): Standing[] {
    const players = round.groups[court][sex].map((name, index) => ({ name, wins: 0, losses: 0, differential: 0, pointsFor: 0, lot: index * 2 + court }));
    round.scores[court].forEach((score, gameIndex) => {
      if (!this.completeScore(score)) return;
      const assignment = this.game(gameIndex);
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

  game(gameIndex: number): GameAssignment {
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

  player(round: RevcoTournamentRound, court: number, sex: number, index: number): string {
    return round.groups[court][sex][index];
  }

  complete(round: RevcoTournamentRound): boolean { return round.scores.every((court) => court.every((score) => this.completeScore(score))); }
  completeScore(score: [number | null, number | null]): boolean { return score.every((value) => Number.isInteger(value) && (value as number) >= 0) && score[0] !== score[1]; }
  progress(round: RevcoTournamentRound): number { return round.scores.flat().filter((score) => this.completeScore(score)).length; }

  private compare(left: Standing, right: Standing): number { return right.wins - left.wins || right.differential - left.differential || right.pointsFor - left.pointsFor || left.lot - right.lot; }
  private parseNames(value: string): string[] { return value.split(/\r?\n/).map((name) => name.trim()).filter(Boolean); }
  private validNames(names: string[]): boolean { return names.length === 10 && new Set(names.map((name) => name.toLowerCase())).size === 10; }
  private shuffle(values: string[]): string[] { const copy = [...values]; for (let i = copy.length - 1; i > 0; i -= 1) { const j = Math.floor(Math.random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; } return copy; }
  private newRound(groups: [[string[], string[]], [string[], string[]]]): RevcoTournamentRound { return { groups: groups.map((court) => court.map((players) => this.shuffle(players))) as [[string[], string[]], [string[], string[]]], scores: Array.from({ length: 2 }, () => Array.from({ length: 5 }, () => [null, null] as [number | null, number | null])) }; }
}
