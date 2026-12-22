import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CourtTournamentPageBase } from '../../util/court-tournament-page.base';
import { RevcoTournamentRound } from '../../models/event.models';
import { parseCupidPairCsv } from '../../util/cupid-pair-import-rules';

@Component({
  selector: 'app-cupid-shuffle-page',
  standalone: true,
  host: { '[class.public-view]': '!scoring.isAdmin' },
  imports: [FormsModule],
  templateUrl: './cupid-shuffle-page.component.html',
  styleUrl: '../../util/court-tournament-page.scss'
})
export class CupidShufflePageComponent extends CourtTournamentPageBase {
  readonly isCupidShuffle = true;
  selectedFormat: 'court-ladder' | 'seeded-pools' = this.tournament?.format ?? 'court-ladder';

  override get isSeededPoolFormat(): boolean {
    return this.selectedFormat === 'seeded-pools';
  }

  override get maxCupidPairs(): number {
    return this.isSeededPoolFormat ? 16 : 96;
  }

  moveCupidPair(index: number, direction: -1 | 1): void {
    const destination = index + direction;
    if (destination < 0 || destination >= this.cupidPairs.length) return;
    const pairs = [...this.cupidPairs];
    [pairs[index], pairs[destination]] = [pairs[destination], pairs[index]];
    this.cupidPairs = pairs;
  }

  async importPairsCsv(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const result = parseCupidPairCsv(file.name, await file.text(), this.maxCupidPairs);
      if (result.errors.length) {
        this.status = result.errors.slice(0, 3).join(' ');
        return;
      }
      const hasExistingNames = this.cupidPairs.some((pair) => pair.man.trim() || pair.woman.trim());
      if (hasExistingNames && !confirm('Replace the currently entered Cupid Shuffle teams with the CSV teams?')) return;
      this.cupidPairs = result.pairs;
      this.status = `Imported ${result.pairs.length} team${result.pairs.length === 1 ? '' : 's'} from ${file.name}.`;
    } catch {
      this.status = 'The CSV file could not be read.';
    }
  }

  override async drawOpeningRound(): Promise<void> {
    if (!this.isSeededPoolFormat) {
      if (this.tournament) this.tournament.format = 'court-ladder';
      await super.drawOpeningRound();
      return;
    }
    if (!this.scoring.isAdmin || this.tournament?.rounds.length || !this.scoring.event) return;
    const [men, women] = this.cupidPairNames();
    if (men.length !== 16 || !this.validNames(men) || !this.validNames(women)) {
      this.status = 'Enter exactly 16 complete teams with distinct names.';
      return;
    }
    const poolSeeds = [
      [0, 7, 8, 15],
      [1, 6, 9, 14],
      [2, 5, 10, 13],
      [3, 4, 11, 12]
    ];
    const groups = poolSeeds.map((seeds) => [
      seeds.map((seed) => men[seed]),
      seeds.map((seed) => women[seed])
    ] as [string[], string[]]);
    this.courtCount = 2;
    this.scoring.event.revcoTournament = {
      format: 'seeded-pools',
      men,
      women,
      courtCount: 2,
      rounds: [],
      updatedAt: null
    };
    this.scoring.event.revcoTournament.rounds = [this.newRound(groups)];
    this.selectedRound = 0;
    this.status = (await this.scoring.saveRevcoTournament())
      ? 'Seeded Round 1 pools saved.'
      : 'The opening pools could not be saved.';
  }

  override async advance(): Promise<void> {
    if (!this.isSeededPoolFormat) {
      await super.advance();
      return;
    }
    const tournament = this.tournament;
    const round = this.round;
    if (!tournament || !round || !this.complete(round) || this.selectedRound !== tournament.rounds.length - 1 || this.selectedRound >= 2) return;
    const groups = this.selectedRound === 0 ? this.buildSeededRoundTwo(round) : this.buildSeededFinalRound(round);
    tournament.rounds.push(this.newRound(groups));
    this.selectedRound += 1;
    this.status = (await this.scoring.saveRevcoTournament())
      ? `Round ${this.selectedRound + 1} pools saved.`
      : 'The next round could not be saved.';
  }

  override courtLabel(roundIndex: number, pool: number): string {
    if (!this.isSeededPoolFormat) return super.courtLabel(roundIndex, pool);
    const labels = roundIndex === 0
      ? ['Pool A', 'Pool B', 'Pool C', 'Pool D']
      : roundIndex === 1
        ? ['Top 1', 'Top 2', 'Lower 1', 'Lower 2']
        : ['Gold', 'Silver', 'Bronze', 'Copper'];
    return `Court ${(pool % 2) + 1} · ${labels[pool]}`;
  }

  private buildSeededRoundTwo(round: RevcoTournamentRound): Array<[string[], string[]]> {
    const ranked = round.groups.map((_, pool) => [0, 1, 2, 3].map((place) => this.pairAt(round, pool, place)));
    return [
      [ranked[0][0], ranked[1][1], ranked[2][0], ranked[3][1]],
      [ranked[1][0], ranked[0][1], ranked[3][0], ranked[2][1]],
      [ranked[0][2], ranked[1][3], ranked[2][2], ranked[3][3]],
      [ranked[1][2], ranked[0][3], ranked[3][2], ranked[2][3]]
    ].map((pairs) => this.groupFromPairs(pairs));
  }

  private buildSeededFinalRound(round: RevcoTournamentRound): Array<[string[], string[]]> {
    const ranked = round.groups.map((_, pool) => [0, 1, 2, 3].map((place) => this.pairAt(round, pool, place)));
    return [
      [ranked[0][0], ranked[0][1], ranked[1][0], ranked[1][1]],
      [ranked[0][2], ranked[1][2], ranked[2][0], ranked[3][0]],
      [ranked[0][3], ranked[1][3], ranked[2][1], ranked[3][1]],
      [ranked[2][2], ranked[2][3], ranked[3][2], ranked[3][3]]
    ].map((pairs) => this.groupFromPairs(pairs));
  }

  private pairAt(round: RevcoTournamentRound, pool: number, place: number): [string, string] {
    const man = this.pairStandings(round, pool)[place].name;
    const index = round.groups[pool][0].indexOf(man);
    return [man, round.groups[pool][1][index]];
  }

  private groupFromPairs(pairs: Array<[string, string]>): [string[], string[]] {
    return [pairs.map((pair) => pair[0]), pairs.map((pair) => pair[1])];
  }
}
