import { Routes } from '@angular/router';
import { adminSetupGuard } from './service/admin-setup.guard';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./routes/choose-event-page/choose-event-page.component').then(
        (module) => module.ChooseEventPageComponent
      ),
    title: 'Cheabs Live Scoring'
  },
  {
    path: 'import-event',
    canActivate: [adminSetupGuard],
    loadComponent: () =>
      import('./routes/import-event-page/import-event-page.component').then(
        (module) => module.ImportEventPageComponent
      ),
    title: 'Import Event'
  },
  {
    path: 'events/:eventCode',
    title: 'Cheabs Live Scoring',
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./routes/event-dashboard-page/event-dashboard-page.component').then(
            (module) => module.EventDashboardPageComponent
          )
      },
      {
        path: 'king-queen',
        loadComponent: () =>
          import('./routes/revco-tournament-page/revco-tournament-page.component').then(
            (module) => module.RevcoTournamentPageComponent
          )
      },
      {
        path: 'cupid-shuffle',
        loadComponent: () =>
          import('./routes/revco-tournament-page/revco-tournament-page.component').then(
            (module) => module.RevcoTournamentPageComponent
          )
      },
      {
        path: 'playoffs',
        loadComponent: () =>
          import('./routes/playoffs-page/playoffs-page.component').then((module) => module.PlayoffsPageComponent)
      },
      {
        path: 'playoffs/:playoffId',
        loadComponent: () =>
          import('./routes/playoff-view-page/playoff-view-page.component').then(
            (module) => module.PlayoffViewPageComponent
          )
      },
      {
        path: 'playoffs/:playoffId/setup',
        canActivate: [adminSetupGuard],
        loadComponent: () =>
          import('./routes/playoff-setup-page/playoff-setup-page.component').then(
            (module) => module.PlayoffSetupPageComponent
          )
      },
      {
        path: 'new-pool',
        canActivate: [adminSetupGuard],
        loadComponent: () =>
          import('./routes/pool-setup-page/pool-setup-page.component').then((module) => module.PoolSetupPageComponent)
      },
      {
        path: 'pools/:poolId',
        loadComponent: () => import('./routes/pool-page/pool-page.component').then((module) => module.PoolPageComponent)
      },
      {
        path: 'pools/:poolId/timer',
        loadComponent: () =>
          import('./routes/pool-timer-page/pool-timer-page.component').then((module) => module.PoolTimerPageComponent)
      },
      {
        path: 'pools/:poolId/setup',
        canActivate: [adminSetupGuard],
        loadComponent: () =>
          import('./routes/pool-setup-page/pool-setup-page.component').then((module) => module.PoolSetupPageComponent)
      }
    ]
  },
  {
    path: '**',
    redirectTo: ''
  }
];
