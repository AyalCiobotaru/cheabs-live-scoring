import { PoolState } from './pool.models';
import { PlayoffConfiguration } from './playoff.models';

export interface EventState {
  code: string;
  name: string;
  type: 'standard' | 'king-queen';
  pools: PoolState[];
  playoffs: PlayoffConfiguration[];
  revcoTournament: RevcoTournamentState | null;
  activePoolId: string | null;
  updatedAt: string | null;
}

export interface RevcoTournamentRound {
  groups: [[string[], string[]], [string[], string[]]];
  scores: Array<Array<[number | null, number | null]>>;
}

export interface RevcoTournamentState {
  men: string[];
  women: string[];
  rounds: RevcoTournamentRound[];
  updatedAt: string | null;
}
