import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CourtTournamentPageBase } from '../../util/court-tournament-page.base';

@Component({
  selector: 'app-king-queen-page',
  standalone: true,
  host: { '[class.public-view]': '!scoring.isAdmin' },
  imports: [FormsModule],
  templateUrl: './king-queen-page.component.html',
  styleUrl: '../../util/court-tournament-page.scss'
})
export class KingQueenPageComponent extends CourtTournamentPageBase {
  readonly isCupidShuffle = false;
}
