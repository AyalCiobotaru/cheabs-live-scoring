import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CourtTournamentPageBase } from '../../util/court-tournament-page.base';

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
}
