import { Rest } from 'ably';
import vision from '@google-cloud/vision';

const EVENT_TTL_SECONDS = 31 * 24 * 60 * 60;
const DIVISION_OPTIONS = ['Open', 'AA', 'A/AA', 'A', 'BB', 'B/BB', 'B'];
const POOL_CATEGORY_OPTIONS = ['Women', 'Men', 'Coed', 'RevCo'];
const CSV_IMPORT_HEADERS = [
  'event_code',
  'event_name',
  'pool_key',
  'pool_title',
  'pool_order',
  'division',
  'team_count',
  'games_per_match',
  'target_score',
  'point_cap',
  'schedule_preset',
  'seed',
  'team_name'
];
const REQUIRED_IMPORT_VALUES = new Set([
  'event_code',
  'event_name',
  'pool_key',
  'pool_title',
  'division',
  'team_count',
  'seed',
  'team_name'
]);
const IMPORT_POOL_SETTING_COLUMNS = [
  'pool_title',
  'pool_order',
  'division',
  'team_count',
  'games_per_match',
  'target_score',
  'point_cap',
  'schedule_preset'
];
const IMPORT_NUMERIC_COLUMNS = new Set([
  'pool_order',
  'team_count',
  'games_per_match',
  'target_score',
  'point_cap',
  'seed'
]);
const SUPPORTED_TEAM_COUNTS = new Set([3, 4, 5, 6, 7]);
const STANDARD_SCHEDULES = {
  3: [
    [1, 2, 3],
    [2, 3, 1],
    [1, 3, 2],
    [1, 2, 3],
    [2, 3, 1],
    [1, 3, 2]
  ],
  4: [
    [2, 4, 1],
    [1, 3, 2],
    [1, 4, 3],
    [2, 3, 1],
    [3, 4, 2],
    [1, 2, 4]
  ],
  5: [
    [2, 5, 3],
    [1, 4, 2],
    [3, 5, 1],
    [2, 4, 5],
    [1, 3, 4],
    [4, 5, 1],
    [2, 3, 4],
    [1, 5, 2],
    [3, 4, 5],
    [1, 2, 3]
  ],
  6: [
    [3, 5, 1],
    [4, 6, 2],
    [1, 5, 3],
    [2, 6, 4],
    [1, 3, 5],
    [2, 4, 6],
    [3, 6, 1],
    [4, 5, 2],
    [1, 6, 4],
    [2, 5, 3],
    [1, 4, 6],
    [2, 3, 5],
    [3, 4, 1],
    [5, 6, 2],
    [1, 2, 3]
  ],
  7: [
    [2, 7, 1],
    [3, 5, 4],
    [1, 7, 2],
    [4, 6, 3],
    [2, 5, 1],
    [3, 6, 7],
    [1, 4, 5],
    [3, 7, 6],
    [1, 5, 4],
    [2, 6, 3],
    [4, 5, 7],
    [6, 7, 5],
    [1, 3, 2],
    [5, 7, 6],
    [2, 4, 3],
    [1, 6, 5],
    [2, 3, 4],
    [5, 6, 1],
    [4, 7, 2],
    [1, 2, 6],
    [3, 4, 7]
  ]
};

let ablyRest;
let visionClient;

export async function handleApiRequest(request, response) {
  try {
    if (request.method === 'OPTIONS') {
      return empty(response, 204);
    }

    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    const route = `${request.method} ${url.pathname}`;
    const eventMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)$/);
    const bulkPoolsMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)\/pools\/bulk$/);
    const poolMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)\/pools\/([^/]+)$/);
    const matchMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)\/pools\/([^/]+)\/matches\/([^/]+)$/);
    const finalMatch = url.pathname.match(
      /^\/api\/scoring\/events\/([A-Z0-9-]+)\/pools\/([^/]+)\/matches\/([^/]+)\/final$/
    );
    const playoffMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)\/playoffs\/([^/]+)$/);
    const playoffScoreMatch = url.pathname.match(
      /^\/api\/scoring\/events\/([A-Z0-9-]+)\/playoffs\/([^/]+)\/matches\/([^/]+)$/
    );
    const revcoTournamentMatch = url.pathname.match(/^\/api\/scoring\/events\/([A-Z0-9-]+)\/revco-tournament$/);

    if (route === 'GET /api/health') {
      return json(response, { ok: true });
    }

    if (route === 'GET /api/scoring/realtime-config') {
      return json(response, {
        enabled: Boolean(process.env.ABLY_API_KEY),
        persistenceEnabled: isRedisConfigured()
      });
    }

    if (route === 'POST /api/scoring/admin-login') {
      requireAdmin(request);
      return json(response, { ok: true });
    }

    if (route === 'GET /api/scoring/ably-token') {
      return json(response, await createScoringAblyTokenRequest());
    }

    if (route === 'POST /api/scoring/sheet-ocr') {
      requireAdmin(request);
      const payload = await readJson(request);
      return json(response, await readPoolSheetOcr(payload.imageDataUrl));
    }

    if (route === 'POST /api/scoring/events') {
      requireAdmin(request);
      const payload = await readJson(request);
      const code = normalizeEventCode(payload.code);
      const now = new Date().toISOString();
      const existing = await readEvent(code);

      if (existing) {
        throw httpError(409, 'An event with that code already exists.', 'ERR_EVENT_EXISTS');
      }

      const event = sanitizeEvent(
        {
          code,
          name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : code,
          type: payload.type === 'king-queen' || payload.type === 'cupid-shuffle' ? payload.type : 'standard',
          revcoTournament:
            payload.type === 'king-queen' || payload.type === 'cupid-shuffle'
              ? {
                  ...(payload.type === 'cupid-shuffle' ? { format: 'court-ladder' } : {}),
                  men: [],
                  women: [],
                  courtCount: 2,
                  rounds: [],
                  updatedAt: now
                }
              : null,
          pools: [],
          activePoolId: null,
          updatedAt: now
        },
        code
      );
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event }, 201);
    }

    if (route === 'POST /api/scoring/events/import') {
      requireAdmin(request);
      const payload = await readJson(request);
      const result = await buildCsvImportEvent(payload);

      if (result.errors.length > 0) {
        return json(response, { errors: result.errors, warnings: result.warnings }, 400);
      }

      const existing = await readEvent(result.event.code);

      if (existing) {
        return json(
          response,
          {
            errors: [{ lineNumber: null, message: 'An event with that code already exists.' }],
            warnings: result.warnings
          },
          409
        );
      }

      await writeEvent(result.event);
      await publishEvent(result.event, 'event-updated');
      return json(response, { event: result.event, warnings: result.warnings }, 201);
    }

    if (eventMatch && request.method === 'GET') {
      const code = normalizeEventCode(eventMatch[1]);
      const event = await readEvent(code);

      if (!event) {
        throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      }

      return json(response, { event: isAdminRequest(request) ? event : publicEvent(event) });
    }

    if (revcoTournamentMatch && request.method === 'PUT') {
      requireAdmin(request);
      const code = normalizeEventCode(revcoTournamentMatch[1]);
      const event = await readEvent(code);
      if (!event) throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      if (event.type !== 'king-queen' && event.type !== 'cupid-shuffle') {
        throw httpError(409, 'This is not a tournament event.', 'ERR_EVENT_TYPE');
      }
      const payload = await readJson(request);
      event.revcoTournament = sanitizeRevcoTournament(payload.tournament);
      event.updatedAt = event.revcoTournament.updatedAt;
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event });
    }

    if (bulkPoolsMatch && request.method === 'PUT') {
      requireAdmin(request);
      const code = normalizeEventCode(bulkPoolsMatch[1]);
      const payload = await readJson(request);
      const event = await readEvent(code);

      if (!event) {
        throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      }

      const category = normalizePoolCategory(payload.category);
      const division = normalizeDivision(payload.division);
      const incomingPools = Array.isArray(payload.pools)
        ? payload.pools.map((pool) => sanitizePool({ ...pool, category, division })).filter(Boolean)
        : [];

      if (incomingPools.length === 0) {
        throw httpError(400, 'At least one generated pool is required.', 'ERR_POOLS_REQUIRED');
      }

      if (incomingPools.some((pool) => pool.category !== category || pool.division !== division)) {
        throw httpError(400, 'Generated pools must use the selected category and division.', 'ERR_POOL_DIVISION');
      }

      const replaceDivisionPools = Boolean(payload.replaceDivisionPools);
      const existingDivisionPools = event.pools.filter(
        (pool) => normalizePoolCategory(pool.category) === category && normalizeDivision(pool.division) === division
      );
      const overwritesScoredPools = replaceDivisionPools && existingDivisionPools.some(hasStartedScoring);

      if (overwritesScoredPools && payload.confirmOverwriteScored !== true) {
        throw httpError(409, 'Replacing scored pools requires confirmation.', 'ERR_SCORED_POOLS_CONFIRMATION');
      }

      const firstDivisionIndex = event.pools.findIndex(
        (pool) => normalizePoolCategory(pool.category) === category && normalizeDivision(pool.division) === division
      );
      const lastDivisionIndex = event.pools.reduce(
        (lastIndex, pool, index) =>
          normalizePoolCategory(pool.category) === category && normalizeDivision(pool.division) === division
            ? index
            : lastIndex,
        -1
      );
      let pools;

      if (replaceDivisionPools) {
        const insertIndex = firstDivisionIndex >= 0 ? firstDivisionIndex : event.pools.length;
        pools = event.pools.filter(
          (pool) => normalizePoolCategory(pool.category) !== category || normalizeDivision(pool.division) !== division
        );
        pools.splice(insertIndex, 0, ...incomingPools);
      } else {
        const insertIndex = lastDivisionIndex >= 0 ? lastDivisionIndex + 1 : event.pools.length;
        pools = [...event.pools];
        pools.splice(insertIndex, 0, ...incomingPools);
      }

      event.pools = pools;
      event.activePoolId = incomingPools[0]?.id ?? event.activePoolId;
      event.updatedAt = new Date().toISOString();
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event });
    }

    if (playoffMatch && request.method === 'PUT') {
      requireAdmin(request);
      const code = normalizeEventCode(playoffMatch[1]);
      const playoffId = decodeURIComponent(playoffMatch[2]);
      const payload = await readJson(request);
      const event = await readEvent(code);
      if (!event) throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      const playoff = sanitizePlayoff({ ...payload.playoff, id: playoffId });
      validatePlayoffForSave(event, playoff);
      const index = event.playoffs.findIndex((candidate) => candidate.id === playoffId);
      const duplicate = event.playoffs.some(
        (candidate) =>
          candidate.id !== playoffId &&
          candidate.category === playoff.category &&
          candidate.division === playoff.division
      );
      if (duplicate) {
        throw httpError(409, 'This category and division already has playoffs.', 'ERR_PLAYOFF_EXISTS');
      }
      event.playoffs =
        index >= 0
          ? event.playoffs.map((candidate) => (candidate.id === playoffId ? playoff : candidate))
          : [...event.playoffs, playoff];
      event.updatedAt = new Date().toISOString();
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event, playoff });
    }

    if (playoffMatch && request.method === 'DELETE') {
      requireAdmin(request);
      const code = normalizeEventCode(playoffMatch[1]);
      const playoffId = decodeURIComponent(playoffMatch[2]);
      const event = await readEvent(code);
      if (!event) throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      event.playoffs = event.playoffs.filter((candidate) => candidate.id !== playoffId);
      event.updatedAt = new Date().toISOString();
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event });
    }

    if (playoffScoreMatch && request.method === 'PUT') {
      const code = normalizeEventCode(playoffScoreMatch[1]);
      const playoffId = decodeURIComponent(playoffScoreMatch[2]);
      const matchId = decodeURIComponent(playoffScoreMatch[3]);
      const payload = await readJson(request);
      const event = await readEvent(code);
      if (!event) throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      const playoff = event.playoffs.find((candidate) => candidate.id === playoffId);
      if (!playoff || (!playoff.published && !isAdminRequest(request))) {
        throw httpError(404, 'Playoff bracket not found.', 'ERR_PLAYOFF_NOT_FOUND');
      }
      if (!playoff.editable && !isAdminRequest(request)) {
        throw httpError(403, 'Scoring is closed for these playoffs.', 'ERR_PLAYOFF_NOT_EDITABLE');
      }
      const bracket = [...playoff.gold.matches, ...playoff.silver.matches].some((candidate) => candidate.id === matchId)
        ? playoff.gold.matches.some((candidate) => candidate.id === matchId)
          ? playoff.gold
          : playoff.silver
        : null;
      if (!bracket) throw httpError(404, 'Playoff match not found.', 'ERR_PLAYOFF_MATCH_NOT_FOUND');
      const existing = bracket.matches.find((candidate) => candidate.id === matchId);
      const match = sanitizePlayoffMatch({
        ...existing,
        ...payload.match,
        id: matchId,
        updatedAt: new Date().toISOString()
      });
      if (match.final) {
        match.winnerTeamId = playoffWinner(match);
        if (!match.winnerTeamId)
          throw httpError(400, 'The match does not have a clinched winner.', 'ERR_WINNER_REQUIRED');
      } else {
        match.winnerTeamId = null;
      }
      bracket.matches = bracket.matches.map((candidate) => (candidate.id === matchId ? match : candidate));
      applyPlayoffAdvancement(playoff, bracket, match);
      playoff.updatedAt = match.updatedAt;
      event.updatedAt = match.updatedAt;
      await writeEvent(event);
      await publishEvent(event, 'event-updated');
      return json(response, { event: isAdminRequest(request) ? event : publicEvent(event), playoff, match });
    }

    if (poolMatch && request.method === 'PUT') {
      requireAdmin(request);
      const code = normalizeEventCode(poolMatch[1]);
      const poolId = decodeURIComponent(poolMatch[2]);
      const payload = await readJson(request);
      const existingEvent = await readEvent(code);
      const event =
        existingEvent ??
        sanitizeEvent(
          {
            code,
            name: typeof payload.eventName === 'string' && payload.eventName.trim() ? payload.eventName.trim() : code,
            pools: [],
            activePoolId: null,
            updatedAt: new Date().toISOString()
          },
          code
        );

      const pool = sanitizePool({
        ...payload.pool,
        id: poolId,
        imagePreview: null,
        updatedAt: new Date().toISOString()
      });
      const existingIndex = event.pools.findIndex((candidate) => candidate.id === pool.id);
      event.pools =
        existingIndex >= 0
          ? event.pools.map((candidate) => (candidate.id === pool.id ? pool : candidate))
          : [...event.pools, pool];
      event.activePoolId = pool.id;
      event.updatedAt = new Date().toISOString();
      await writeEvent(event);
      if (pool.hidden) {
        await publishEvent(event, 'event-updated');
      } else {
        await publishPoolSetup(event.code, pool);
      }
      return json(response, { event });
    }

    if (poolMatch && request.method === 'DELETE') {
      requireAdmin(request);
      const code = normalizeEventCode(poolMatch[1]);
      const poolId = decodeURIComponent(poolMatch[2]);
      const event = await readEvent(code);

      if (!event) {
        throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      }

      if (!event.pools.some((candidate) => candidate.id === poolId)) {
        throw httpError(404, 'Pool not found.', 'ERR_POOL_NOT_FOUND');
      }

      event.pools = event.pools.filter((candidate) => candidate.id !== poolId);
      event.activePoolId = event.activePoolId === poolId ? (event.pools[0]?.id ?? null) : event.activePoolId;
      event.updatedAt = new Date().toISOString();
      await writeEvent(event);
      await publishPoolDeleted(event.code, poolId);
      return json(response, { event });
    }

    if ((matchMatch || finalMatch) && request.method === 'PUT') {
      const routeMatch = matchMatch ?? finalMatch;
      const code = normalizeEventCode(routeMatch[1]);
      const poolId = decodeURIComponent(routeMatch[2]);
      const matchId = decodeURIComponent(routeMatch[3]);
      const payload = await readJson(request);
      const event = await readEvent(code);

      if (!event) {
        throw httpError(404, 'Event not found.', 'ERR_EVENT_NOT_FOUND');
      }

      const pool = event.pools.find((candidate) => candidate.id === poolId);

      if (!pool) {
        throw httpError(404, 'Pool not found.', 'ERR_POOL_NOT_FOUND');
      }

      if (pool.hidden && !isAdminRequest(request)) {
        throw httpError(404, 'Pool not found.', 'ERR_POOL_NOT_FOUND');
      }

      if (pool.editable === false && !isAdminRequest(request)) {
        throw httpError(403, 'Scoring is closed for this pool.', 'ERR_POOL_NOT_EDITABLE');
      }

      const match = sanitizeMatch(
        {
          ...payload.match,
          id: matchId,
          final: finalMatch ? true : Boolean(payload.match?.final),
          updatedAt: new Date().toISOString()
        },
        pool.gamesPerMatch,
        pool.pointCap,
        pool.teamCount
      );
      const existingIndex = pool.matches.findIndex((candidate) => candidate.id === match.id);

      if (existingIndex < 0) {
        throw httpError(404, 'Match not found.', 'ERR_MATCH_NOT_FOUND');
      }

      const timerBefore = poolTimerUpdate(pool);
      pool.matches = pool.matches.map((candidate) => (candidate.id === match.id ? match : candidate));
      applyMatchTimerAction(pool, match, payload.timerAction);
      pool.updatedAt = match.updatedAt;
      event.updatedAt = match.updatedAt;
      await writeEvent(event);
      await publishMatch(event.code, pool.id, match);
      if (!sameTimerUpdate(timerBefore, poolTimerUpdate(pool))) {
        await publishPoolTimer(event.code, pool.id, poolTimerUpdate(pool));
      }
      return json(response, { event, match });
    }

    return json(response, { error: 'Not found' }, 404);
  } catch (error) {
    const status = error.statusCode ?? 500;
    console.error(`[${new Date().toISOString()}] ${request.method} ${request.url} failed`, {
      code: error.code,
      message: error.message
    });
    return json(
      response,
      {
        error: [400, 401, 403, 404, 409, 413].includes(status) ? error.message : 'Internal server error',
        code: error.code ?? 'ERR_INTERNAL',
        message: error.message
      },
      status
    );
  }
}

async function createScoringAblyTokenRequest() {
  const key = process.env.ABLY_API_KEY;

  if (!key) {
    throw httpError(503, 'Ably is not configured.', 'ERR_ABLY_NOT_CONFIGURED');
  }

  ablyRest ??= new Rest({ key });
  return ablyRest.auth.createTokenRequest({
    ttl: 60 * 60 * 1000,
    capability: JSON.stringify({
      'cheabs:live-scoring:*': ['publish', 'subscribe', 'history']
    })
  });
}

async function publishEvent(event, kind) {
  if (!process.env.ABLY_API_KEY) {
    return;
  }

  ablyRest ??= new Rest({ key: process.env.ABLY_API_KEY });
  const channel = ablyRest.channels.get(eventChannelName(event.code));
  await channel.publish('event-update', {
    clientId: 'server',
    eventCode: event.code,
    kind,
    message: 'Scoring event update.',
    updatedAt: new Date().toISOString(),
    event: publicEvent(event)
  });
}

async function publishPoolSetup(eventCode, pool) {
  if (!process.env.ABLY_API_KEY) {
    return;
  }

  ablyRest ??= new Rest({ key: process.env.ABLY_API_KEY });
  const channel = ablyRest.channels.get(eventChannelName(eventCode));
  await channel.publish('event-update', {
    clientId: 'server',
    eventCode,
    kind: 'pool-setup-updated',
    message: 'Scoring pool setup update.',
    updatedAt: new Date().toISOString(),
    pool: stripPoolImage(pool)
  });
}

async function publishPoolDeleted(eventCode, poolId) {
  if (!process.env.ABLY_API_KEY) {
    return;
  }

  ablyRest ??= new Rest({ key: process.env.ABLY_API_KEY });
  const channel = ablyRest.channels.get(eventChannelName(eventCode));
  await channel.publish('event-update', {
    clientId: 'server',
    eventCode,
    kind: 'pool-deleted',
    message: 'Scoring pool deleted.',
    updatedAt: new Date().toISOString(),
    poolId
  });
}

async function publishMatch(eventCode, poolId, match) {
  if (!process.env.ABLY_API_KEY) {
    return;
  }

  ablyRest ??= new Rest({ key: process.env.ABLY_API_KEY });
  const channel = ablyRest.channels.get(eventChannelName(eventCode));
  await channel.publish('event-update', {
    schemaVersion: 1,
    clientId: 'server',
    eventCode,
    kind: 'match-updated',
    message: 'Scoring match update.',
    updatedAt: new Date().toISOString(),
    poolId,
    match
  });
}

async function publishPoolTimer(eventCode, poolId, timer) {
  if (!process.env.ABLY_API_KEY) {
    return;
  }

  ablyRest ??= new Rest({ key: process.env.ABLY_API_KEY });
  const channel = ablyRest.channels.get(eventChannelName(eventCode));
  await channel.publish('event-update', {
    clientId: 'server',
    eventCode,
    kind: 'pool-timer-updated',
    message: 'Scoring pool timer update.',
    updatedAt: new Date().toISOString(),
    poolId,
    timer
  });
}

async function readEvent(code) {
  const result = await redisCommand(['GET', eventKey(code)]);

  if (!result) {
    return null;
  }

  return sanitizeEvent(JSON.parse(result), code);
}

async function writeEvent(event) {
  await redisCommand([
    'SET',
    eventKey(event.code),
    JSON.stringify(stripEventImages(event)),
    'EX',
    String(EVENT_TTL_SECONDS)
  ]);
}

async function redisCommand(command) {
  if (!isRedisConfigured()) {
    throw httpError(503, 'Upstash Redis is not configured.', 'ERR_REDIS_NOT_CONFIGURED');
  }

  const response = await fetch(process.env.UPSTASH_REDIS_REST_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(command)
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok || body.error) {
    throw httpError(502, body.error || 'Unable to reach Upstash Redis.', 'ERR_REDIS');
  }

  return body.result;
}

function isRedisConfigured() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function eventKey(code) {
  return `event:${code}`;
}

function eventChannelName(code) {
  return `cheabs:live-scoring:event:${code}`;
}

function normalizeEventCode(value) {
  const code = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

  if (!/^[A-Z0-9][A-Z0-9-]{1,31}$/.test(code)) {
    throw httpError(400, 'Use an event code with letters, numbers, or hyphens.', 'ERR_EVENT_CODE');
  }

  return code;
}

function normalizeDivision(value) {
  const division = typeof value === 'string' ? value.trim() : '';
  return DIVISION_OPTIONS.includes(division) ? division : DIVISION_OPTIONS[0];
}

function normalizePoolCategory(value) {
  const category = typeof value === 'string' ? value.trim() : '';
  return POOL_CATEGORY_OPTIONS.includes(category) ? category : 'Men';
}

function sanitizeEvent(event, code) {
  const pools = Array.isArray(event?.pools) ? event.pools.map(sanitizePool).filter(Boolean) : [];
  const playoffs = Array.isArray(event?.playoffs) ? event.playoffs.map(sanitizePlayoff).filter(Boolean) : [];
  const activePoolId =
    typeof event?.activePoolId === 'string' && pools.some((pool) => pool.id === event.activePoolId)
      ? event.activePoolId
      : (pools[0]?.id ?? null);

  return {
    code,
    name: typeof event?.name === 'string' && event.name.trim() ? event.name.trim() : code,
    type: event?.type === 'cupid-shuffle'
      ? 'cupid-shuffle'
      : event?.revcoTournament || event?.type === 'king-queen'
        ? 'king-queen'
        : 'standard',
    pools,
    playoffs,
    revcoTournament: event?.revcoTournament ? sanitizeRevcoTournament(event.revcoTournament) : null,
    activePoolId,
    updatedAt: typeof event?.updatedAt === 'string' ? event.updatedAt : new Date().toISOString()
  };
}

function sanitizeRevcoTournament(tournament) {
  const names = (value) =>
    Array.isArray(value)
      ? value.map((name) => (typeof name === 'string' ? name.trim() : '')).filter(Boolean).slice(0, 96)
      : [];
  const inferredCourtCount = Array.isArray(tournament?.rounds?.[0]?.groups)
    ? tournament.rounds[0].groups.length
    : 2;
  const courtCount = clampWholeNumber(tournament?.courtCount ?? inferredCourtCount, 1, 12);
  const format = tournament?.format === 'seeded-pools' ? 'seeded-pools' : 'court-ladder';
  const groupCount = format === 'seeded-pools' ? 4 : courtCount;
  const sourceRounds = Array.isArray(tournament?.rounds) ? tournament.rounds.slice(0, 3) : [];
  const rounds = sourceRounds.map((round) => {
    const groups = Array.from({ length: groupCount }, (_, court) =>
      Array.from({ length: 2 }, (_, sex) => names(round?.groups?.[court]?.[sex]).slice(0, 8))
    );
    const assignments = Array.from({ length: groupCount }, (_, court) => {
      const size = groups[court][0].length;
      const gameCount = format === 'seeded-pools' ? 3 : size === 8 ? 10 : size;
      return Array.from({ length: gameCount }, (_, game) =>
        sanitizeRevcoAssignment(round?.assignments?.[court]?.[game], size, format === 'seeded-pools')
      );
    });
    return {
      groups,
      scores: Array.from({ length: groupCount }, (_, court) =>
        Array.from({ length: format === 'seeded-pools' ? 3 : groups[court][0].length === 8 ? 10 : groups[court][0].length }, (_, game) =>
        Array.from({ length: 2 }, (_, side) => {
          const source = round?.scores?.[court]?.[game]?.[side];
          const value = Number(source);
          return source !== null && source !== '' && Number.isInteger(value) && value >= 0 && value <= 99 ? value : null;
        })
      )
      ),
      ...(assignments.every((court) => court.every(Boolean)) ? { assignments } : {})
    };
  });
  return {
    format,
    men: names(tournament?.men),
    women: names(tournament?.women),
    courtCount,
    rounds,
    updatedAt: typeof tournament?.updatedAt === 'string' ? tournament.updatedAt : new Date().toISOString()
  };
}

function sanitizeRevcoAssignment(assignment, size, noWorkers = false) {
  const pair = (value) =>
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((index) => Number.isInteger(index) && index >= 0 && index < size)
      ? value
      : null;
  const teamAMen = pair(assignment?.teamAMen);
  const teamAWomen = pair(assignment?.teamAWomen);
  const teamBMen = pair(assignment?.teamBMen);
  const teamBWomen = pair(assignment?.teamBWomen);
  const workMan = assignment?.workMan;
  const workWoman = assignment?.workWoman;
  const secondWorkMan = assignment?.secondWorkMan;
  const secondWorkWoman = assignment?.secondWorkWoman;
  const hasSecondWorkers = secondWorkMan !== undefined || secondWorkWoman !== undefined;
  if (
    !teamAMen ||
    !teamAWomen ||
    !teamBMen ||
    !teamBWomen ||
    (!noWorkers && (
      !Number.isInteger(workMan) ||
      workMan < 0 ||
      workMan >= size ||
      !Number.isInteger(workWoman) ||
      workWoman < 0 ||
      workWoman >= size
    )) ||
    (hasSecondWorkers && (
      !Number.isInteger(secondWorkMan) ||
      secondWorkMan < 0 ||
      secondWorkMan >= size ||
      !Number.isInteger(secondWorkWoman) ||
      secondWorkWoman < 0 ||
      secondWorkWoman >= size
    ))
  ) return null;
  if (noWorkers) {
    if (
      new Set([...teamAMen, ...teamBMen]).size !== 4 ||
      new Set([...teamAWomen, ...teamBWomen]).size !== 4
    ) return null;
    return { teamAMen, teamAWomen, teamBMen, teamBWomen };
  }
  if (
    new Set([...teamAMen, ...teamBMen, workMan, ...(hasSecondWorkers ? [secondWorkMan] : [])]).size !== (hasSecondWorkers ? 6 : 5) ||
    new Set([...teamAWomen, ...teamBWomen, workWoman, ...(hasSecondWorkers ? [secondWorkWoman] : [])]).size !== (hasSecondWorkers ? 6 : 5)
  ) return null;
  return {
    teamAMen,
    teamAWomen,
    teamBMen,
    teamBWomen,
    workMan,
    workWoman,
    ...(hasSecondWorkers ? { secondWorkMan, secondWorkWoman } : {})
  };
}

function sanitizePool(pool) {
  if (!pool || typeof pool !== 'object') {
    return null;
  }

  const id = typeof pool.id === 'string' && pool.id.trim() ? pool.id.trim() : createId();
  const teamCount = clampWholeNumber(pool.teamCount, 3, 7);
  const gamesPerMatch = clampWholeNumber(pool.gamesPerMatch, 1, 5);
  const targetScore =
    pool.targetScore == null ? defaultTargetScore(teamCount) : clampWholeNumber(pool.targetScore, 1, 99);
  const pointCap = pool.pointCap == null ? null : Math.max(targetScore, clampWholeNumber(pool.pointCap, 1, 99));
  const matchStartTimerMinutes = clampWholeNumber(pool.matchStartTimerMinutes ?? 10, 0, 99);
  const courtNumbers = parseCourtNumbers(pool.courtNumbers);
  const sourceTeams = Array.isArray(pool.teams) ? pool.teams : [];
  const nextMatchStartAt =
    matchStartTimerMinutes > 0 && typeof pool.nextMatchStartAt === 'string' ? pool.nextMatchStartAt : null;
  const nextMatchStartSourceMatchId =
    nextMatchStartAt && typeof pool.nextMatchStartSourceMatchId === 'string' ? pool.nextMatchStartSourceMatchId : null;

  const seededPoolSource = sanitizeSeededPoolSource(pool.seededPoolSource);

  return {
    id,
    title: typeof pool.title === 'string' && pool.title.trim() ? pool.title.trim() : 'Pool',
    category: normalizePoolCategory(pool.category),
    division: normalizeDivision(pool.division),
    hidden: Boolean(pool.hidden),
    editable: pool.editable !== false,
    teamCount,
    gamesPerMatch,
    targetScore,
    pointCap,
    matchStartTimerMinutes,
    courtNumbers,
    nextMatchStartAt,
    nextMatchStartSourceMatchId,
    teams: Array.from({ length: teamCount }, (_, index) => {
      const seed = index + 1;
      const team = sourceTeams.find((candidate) => Number(candidate?.seed) === seed);

      return {
        id: typeof team?.id === 'string' && team.id.trim() ? team.id.trim() : `${id}-team-${seed}`,
        seed,
        name: typeof team?.name === 'string' && team.name.trim() ? team.name.trim() : `Team ${seed}`,
        seededSourceSeed: seededSourceSeedOrNull(team?.seededSourceSeed)
      };
    }),
    matches: Array.isArray(pool.matches)
      ? pool.matches.map((match) => sanitizeMatch(match, gamesPerMatch, pointCap, teamCount))
      : [],
    seededPoolSource,
    imagePreview: null,
    updatedAt: typeof pool.updatedAt === 'string' ? pool.updatedAt : new Date().toISOString()
  };
}

function sanitizeSeededPoolSource(source) {
  if (!source || source.kind !== 'seeded-import') {
    return null;
  }

  const teams = Array.isArray(source.teams)
    ? source.teams
        .map((team) => {
          const seed = clampWholeNumber(team?.seed, 1, 999);
          const name = typeof team?.name === 'string' && team.name.trim() ? team.name.trim() : '';

          return name ? { seed, name } : null;
        })
        .filter(Boolean)
        .sort((left, right) => left.seed - right.seed)
    : [];

  if (teams.length === 0) {
    return null;
  }

  const formats = {};
  const sourceFormats = source.formats && typeof source.formats === 'object' ? source.formats : {};

  for (const size of ['4', '5', '6', '7']) {
    const format = sourceFormats[size] ?? {};
    const targetScore = clampWholeNumber(format.targetScore, 1, 99);
    const pointCap = format.pointCap == null ? null : Math.max(targetScore, clampWholeNumber(format.pointCap, 1, 99));

    formats[size] = {
      gamesPerMatch: clampWholeNumber(format.gamesPerMatch, 1, 5),
      targetScore,
      pointCap,
      schedulePresetId: typeof format.schedulePresetId === 'string' ? format.schedulePresetId.trim() : ''
    };
  }

  const now = new Date().toISOString();

  return {
    kind: 'seeded-import',
    category: normalizePoolCategory(source.category),
    division: normalizeDivision(source.division),
    teams,
    formats,
    prioritizeFiveTeamPools: Boolean(source.prioritizeFiveTeamPools),
    matchStartTimerMinutes: clampWholeNumber(source.matchStartTimerMinutes ?? 10, 0, 99),
    courtNumbers: parseCourtNumbers(source.courtNumbers),
    hidden: Boolean(source.hidden),
    editable: source.editable !== false,
    createdAt: typeof source.createdAt === 'string' ? source.createdAt : now,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : now
  };
}

function seededSourceSeedOrNull(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 999 ? number : null;
}

function applyMatchTimerAction(pool, match, timerAction) {
  if (timerAction === 'clear') {
    clearPoolTimer(pool);
    return;
  }

  if (timerAction !== 'start' || !match.final || pool.matchStartTimerMinutes <= 0) {
    return;
  }

  const matchIndex = pool.matches.findIndex((candidate) => candidate.id === match.id);

  if (matchIndex < 0 || matchIndex === pool.matches.length - 1) {
    return;
  }

  const now = Date.now();
  pool.nextMatchStartAt = new Date(now + pool.matchStartTimerMinutes * 60_000).toISOString();
  pool.nextMatchStartSourceMatchId = match.id;
}

function clearPoolTimer(pool) {
  pool.nextMatchStartAt = null;
  pool.nextMatchStartSourceMatchId = null;
}

function poolTimerUpdate(pool) {
  return {
    nextMatchStartAt: pool.nextMatchStartAt ?? null,
    nextMatchStartSourceMatchId: pool.nextMatchStartSourceMatchId ?? null
  };
}

function sameTimerUpdate(left, right) {
  return (
    left.nextMatchStartAt === right.nextMatchStartAt &&
    left.nextMatchStartSourceMatchId === right.nextMatchStartSourceMatchId
  );
}

function sanitizeMatch(match, gamesPerMatch, pointCap = 99, teamCount = 7) {
  const sourceGames = Array.isArray(match?.games) ? match.games : [];
  const scoreCap = pointCap == null ? 99 : pointCap;

  return {
    id: typeof match?.id === 'string' && match.id.trim() ? match.id.trim() : createId(),
    courtNumber: nullableInteger(match?.courtNumber, 1, 99),
    refSeed: nullableInteger(match?.refSeed, 1, teamCount),
    teamASeed: nullableInteger(match?.teamASeed, 1, teamCount),
    teamBSeed: nullableInteger(match?.teamBSeed, 1, teamCount),
    games: Array.from({ length: gamesPerMatch }, (_, index) => ({
      scoreA: clampWholeNumber(sourceGames[index]?.scoreA, 0, scoreCap),
      scoreB: clampWholeNumber(sourceGames[index]?.scoreB, 0, scoreCap),
      final: Boolean(sourceGames[index]?.final)
    })),
    final: Boolean(match?.final),
    updatedAt: typeof match?.updatedAt === 'string' ? match.updatedAt : new Date().toISOString()
  };
}

function sanitizePlayoff(playoff) {
  const now = new Date().toISOString();
  return {
    id: typeof playoff?.id === 'string' && playoff.id.trim() ? playoff.id.trim() : createId(),
    category: normalizePoolCategory(playoff?.category),
    division: normalizeDivision(playoff?.division),
    published: Boolean(playoff?.published),
    editable: playoff?.editable !== false,
    reseed: Boolean(playoff?.reseed),
    goldFinishes: sanitizeFinishList(playoff?.goldFinishes, [1, 2]),
    silverFinishes: sanitizeFinishList(playoff?.silverFinishes, [3]),
    gold: sanitizePlayoffBracket(playoff?.gold, 'gold', true),
    silver: sanitizePlayoffBracket(playoff?.silver, 'silver', Boolean(playoff?.silver?.enabled)),
    sourceUpdatedAt: typeof playoff?.sourceUpdatedAt === 'string' ? playoff.sourceUpdatedAt : null,
    unresolvedTiePoolIds: Array.isArray(playoff?.unresolvedTiePoolIds)
      ? playoff.unresolvedTiePoolIds.filter((value) => typeof value === 'string')
      : [],
    updatedAt: typeof playoff?.updatedAt === 'string' ? playoff.updatedAt : now
  };
}

function sanitizePlayoffBracket(bracket, kind, enabled) {
  const matches = Array.isArray(bracket?.matches)
    ? bracket.matches.map((match) => sanitizePlayoffMatch({ ...match, bracket: kind }))
    : [];
  resolvePlayoffByes(matches);
  assignThreeTeamByeWorkTeam(matches);
  return {
    kind,
    enabled,
    matches,
    championTeamId: typeof bracket?.championTeamId === 'string' ? bracket.championTeamId : null
  };
}

function assignThreeTeamByeWorkTeam(matches) {
  const openingMatches = matches.filter((match) => match.round === 0);
  if (openingMatches.length !== 2) return;
  const byeMatches = openingMatches.filter(
    (match) => match.sourceA?.kind === 'bye' || match.sourceB?.kind === 'bye'
  );
  const playedMatches = openingMatches.filter(
    (match) => match.sourceA?.kind !== 'bye' && match.sourceB?.kind !== 'bye'
  );
  if (byeMatches.length !== 1 || playedMatches.length !== 1 || playedMatches[0].workTeamId) return;
  playedMatches[0].workTeamId = byeMatches[0].winnerTeamId;
}

function resolvePlayoffByes(matches) {
  for (const match of [...matches].sort((left, right) => left.round - right.round)) {
    const hasBye = match.sourceA?.kind === 'bye' || match.sourceB?.kind === 'bye';
    const onlyTeamId = match.teamAId || match.teamBId;
    if (!hasBye || !onlyTeamId) continue;
    match.final = true;
    match.winnerTeamId = onlyTeamId;
    for (const next of matches.filter((candidate) => candidate.round === match.round + 1)) {
      if (next.sourceA?.matchId === match.id) next.teamAId = onlyTeamId;
      if (next.sourceB?.matchId === match.id) next.teamBId = onlyTeamId;
    }
  }
}

function sanitizePlayoffMatch(match) {
  const format = match?.format ?? {};
  const setsToWin = clampWholeNumber(format.setsToWin, 1, 3);
  const maxSets = setsToWin * 2 - 1;
  const targetScore = clampWholeNumber(format.targetScore, 1, 99);
  const decidingTargetScore = clampWholeNumber(format.decidingTargetScore, 1, 99);
  const pointCap = format.pointCap == null ? null : Math.max(targetScore, clampWholeNumber(format.pointCap, 1, 99));
  const decidingPointCap =
    pointCap == null || format.decidingPointCap == null
      ? null
      : Math.max(decidingTargetScore, clampWholeNumber(format.decidingPointCap, 1, 99));
  const sourceGames = Array.isArray(match?.games) ? match.games : [];
  return {
    id: typeof match?.id === 'string' && match.id.trim() ? match.id.trim() : createId(),
    bracket: match?.bracket === 'silver' ? 'silver' : 'gold',
    round: clampWholeNumber(match?.round, 0, 3),
    position: clampWholeNumber(match?.position, 0, 7),
    sourceA: sanitizePlayoffSource(match?.sourceA),
    sourceB: sanitizePlayoffSource(match?.sourceB),
    teamAId: typeof match?.teamAId === 'string' ? match.teamAId : null,
    teamBId: typeof match?.teamBId === 'string' ? match.teamBId : null,
    workTeamId: typeof match?.workTeamId === 'string' ? match.workTeamId : null,
    workSourceMatchId: typeof match?.workSourceMatchId === 'string' ? match.workSourceMatchId : null,
    workWinnerSourceMatchId: typeof match?.workWinnerSourceMatchId === 'string' ? match.workWinnerSourceMatchId : null,
    courtNumber: nullableInteger(match?.courtNumber, 1, 99),
    format: { setsToWin, targetScore, pointCap, decidingTargetScore, decidingPointCap },
    games: Array.from({ length: maxSets }, (_, index) => ({
      scoreA: clampWholeNumber(
        sourceGames[index]?.scoreA,
        0,
        setsToWin > 1 && index === maxSets - 1 ? (decidingPointCap ?? 99) : (pointCap ?? 99)
      ),
      scoreB: clampWholeNumber(
        sourceGames[index]?.scoreB,
        0,
        setsToWin > 1 && index === maxSets - 1 ? (decidingPointCap ?? 99) : (pointCap ?? 99)
      ),
      final: Boolean(sourceGames[index]?.final)
    })),
    final: Boolean(match?.final),
    winnerTeamId: typeof match?.winnerTeamId === 'string' ? match.winnerTeamId : null,
    updatedAt: typeof match?.updatedAt === 'string' ? match.updatedAt : null
  };
}

function sanitizePlayoffSource(source) {
  const kinds = new Set(['pool-finish', 'winner', 'team', 'bye']);
  return {
    kind: kinds.has(source?.kind) ? source.kind : 'bye',
    ...(typeof source?.poolId === 'string' ? { poolId: source.poolId } : {}),
    ...(Number.isInteger(Number(source?.finish)) ? { finish: clampWholeNumber(source.finish, 1, 7) } : {}),
    ...(typeof source?.matchId === 'string' ? { matchId: source.matchId } : {}),
    ...(typeof source?.teamId === 'string' ? { teamId: source.teamId } : {}),
    label: typeof source?.label === 'string' ? source.label : 'TBD'
  };
}

function sanitizeFinishList(value, fallback) {
  const values = Array.isArray(value) ? value : fallback;
  return [...new Set(values.map((item) => clampWholeNumber(item, 1, 7)))].sort((a, b) => a - b);
}

function playoffWinner(match) {
  let winsA = 0;
  let winsB = 0;
  for (const game of match.games.filter((candidate) => candidate.final)) {
    if (game.scoreA > game.scoreB) winsA += 1;
    if (game.scoreB > game.scoreA) winsB += 1;
  }
  if (winsA < match.format.setsToWin && winsB < match.format.setsToWin) return null;
  return winsA > winsB ? match.teamAId : match.teamBId;
}

function applyPlayoffAdvancement(playoff, bracket, match) {
  for (const candidate of bracket.matches) {
    if (candidate.sourceA?.matchId === match.id) candidate.teamAId = match.winnerTeamId;
    if (candidate.sourceB?.matchId === match.id) candidate.teamBId = match.winnerTeamId;
  }
  const loserTeamId = match.winnerTeamId
    ? match.winnerTeamId === match.teamAId
      ? match.teamBId
      : match.teamAId
    : null;
  for (const candidate of [...playoff.gold.matches, ...playoff.silver.matches]) {
    if (candidate.workSourceMatchId === match.id) candidate.workTeamId = loserTeamId;
    if (candidate.workWinnerSourceMatchId === match.id) candidate.workTeamId = match.winnerTeamId;
  }
  applyPlayedFeederWorkAssignment(playoff, match, loserTeamId);
  applyGoldSemifinalWorkAssignments(playoff, match, loserTeamId);
  const maxRound = Math.max(...bracket.matches.map((candidate) => candidate.round), 0);
  if (match.final && match.round === maxRound) bracket.championTeamId = match.winnerTeamId;
  if (!match.final && match.round === maxRound) bracket.championTeamId = null;
}

function applyPlayedFeederWorkAssignment(playoff, match, loserTeamId) {
  const allMatches = [...playoff.gold.matches, ...playoff.silver.matches];
  for (const candidate of allMatches) {
    if (candidate.workWinnerSourceMatchId) continue;
    const configuredSource = allMatches.find((feeder) => feeder.id === candidate.workSourceMatchId);
    const configuredSourceIsBye =
      configuredSource && (configuredSource.sourceA?.kind === 'bye' || configuredSource.sourceB?.kind === 'bye');
    if (!configuredSourceIsBye) continue;
    const feederIds = [candidate.sourceA?.matchId, candidate.sourceB?.matchId].filter(Boolean);
    if (!feederIds.includes(match.id)) continue;
    const playedFeeder = feederIds
      .map((id) => allMatches.find((feeder) => feeder.id === id))
      .find((feeder) => feeder && feeder.sourceA?.kind !== 'bye' && feeder.sourceB?.kind !== 'bye');
    if (playedFeeder?.id === match.id) candidate.workTeamId = loserTeamId;
  }
}

function applyGoldSemifinalWorkAssignments(playoff, match, loserTeamId) {
  if (match.bracket !== 'gold') return;
  const goldFinalRound = Math.max(...playoff.gold.matches.map((candidate) => candidate.round), 0);
  const semifinals = playoff.gold.matches
    .filter((candidate) => candidate.round === goldFinalRound - 1)
    .sort((left, right) => left.position - right.position);
  const semifinalIndex = semifinals.findIndex((candidate) => candidate.id === match.id);
  if (semifinalIndex < 0) return;

  const goldFinal = playoff.gold.matches.find((candidate) => candidate.round === goldFinalRound);
  const silverFinalRound = Math.max(...playoff.silver.matches.map((candidate) => candidate.round), 0);
  const silverFinal = playoff.silver.enabled
    ? playoff.silver.matches.find((candidate) => candidate.round === silverFinalRound)
    : null;

  if (semifinalIndex === 0 && goldFinal) goldFinal.workTeamId = loserTeamId;
  if (semifinalIndex === 1 && silverFinal) silverFinal.workTeamId = loserTeamId;
}

function validatePlayoffForSave(event, playoff) {
  const overlap = playoff.goldFinishes.some(
    (finish) => playoff.silver.enabled && playoff.silverFinishes.includes(finish)
  );
  if (overlap) throw httpError(400, 'A pool finish cannot feed both Gold and Silver.', 'ERR_PLAYOFF_FINISH_OVERLAP');
  for (const bracket of [playoff.gold, playoff.silver].filter((candidate) => candidate.enabled)) {
    if (bracket.matches.length === 0) {
      throw httpError(400, `${bracket.kind} needs between two and eight teams.`, 'ERR_PLAYOFF_FIELD_SIZE');
    }
  }
  if (!playoff.published) return;
  if (playoff.unresolvedTiePoolIds.length) {
    throw httpError(
      409,
      'An admin must manually order unresolved pool ties before publication.',
      'ERR_PLAYOFF_TIES_UNRESOLVED'
    );
  }
  const pools = event.pools.filter((pool) => pool.category === playoff.category && pool.division === playoff.division);
  if (!pools.length || pools.some((pool) => !pool.matches.length || pool.matches.some((match) => !match.final))) {
    throw httpError(
      409,
      'Every source pool must be complete before playoffs can be published.',
      'ERR_PLAYOFF_POOLS_INCOMPLETE'
    );
  }
  const unresolved = [playoff.gold, playoff.silver]
    .filter((bracket) => bracket.enabled)
    .flatMap((bracket) => bracket.matches.filter((match) => match.round === 0))
    .some(
      (match) => (match.sourceA.kind !== 'bye' && !match.teamAId) || (match.sourceB.kind !== 'bye' && !match.teamBId)
    );
  if (unresolved) {
    throw httpError(409, 'Every opening-round playoff slot must resolve before publication.', 'ERR_PLAYOFF_UNRESOLVED');
  }
}

function hasStartedScoring(pool) {
  return (pool.matches ?? []).some(
    (match) =>
      match.final || (match.games ?? []).some((game) => wholeNumber(game.scoreA) > 0 || wholeNumber(game.scoreB) > 0)
  );
}

async function buildCsvImportEvent(payload) {
  const rows = Array.isArray(payload?.rows) ? payload.rows.map(normalizeImportRow).filter(Boolean) : [];
  const errors = [];
  const warnings = [];
  const fileName = typeof payload?.fileName === 'string' ? payload.fileName : '';
  const eventCodes = uniqueNonEmpty(rows.map((row) => row.values.event_code)).map((code) =>
    normalizeImportCode(code, errors)
  );
  const eventNames = uniqueNonEmpty(rows.map((row) => row.values.event_name));
  const pools = new Map();
  const now = new Date().toISOString();

  if (!fileName.toLowerCase().endsWith('.csv')) {
    errors.push({ lineNumber: null, message: 'Selected file does not use a .csv extension.' });
  }

  if (rows.length === 0) {
    errors.push({ lineNumber: null, message: 'CSV import has no rows.' });
  }

  for (const row of rows) {
    for (const required of REQUIRED_IMPORT_VALUES) {
      if (!row.values[required]) {
        errors.push({ lineNumber: row.lineNumber, message: `Missing required value "${required}".` });
      }
    }

    for (const column of IMPORT_NUMERIC_COLUMNS) {
      if (row.values[column] && !/^\d+$/.test(row.values[column])) {
        errors.push({ lineNumber: row.lineNumber, message: `"${column}" must be a whole number.` });
      }
    }
  }

  if (eventCodes.length === 0 || !eventCodes[0]) {
    errors.push({ lineNumber: null, message: 'Missing event_code.' });
  } else if (new Set(eventCodes).size > 1) {
    errors.push({ lineNumber: null, message: 'More than one event_code found.' });
  }

  if (eventNames.length === 0) {
    errors.push({ lineNumber: null, message: 'Missing event_name.' });
  } else if (eventNames.length > 1) {
    errors.push({ lineNumber: null, message: 'More than one event_name found.' });
  }

  for (const row of rows) {
    const key = row.values.pool_key;

    if (!key) {
      continue;
    }

    const settings = importSettingsFor(row);
    const team = importTeamFor(row);
    const existing = pools.get(key);

    if (!existing) {
      pools.set(key, {
        key,
        firstLineNumber: row.lineNumber,
        settings,
        teams: team ? [team] : []
      });
      continue;
    }

    for (const column of IMPORT_POOL_SETTING_COLUMNS) {
      if ((existing.settings[column] ?? '') !== (settings[column] ?? '')) {
        errors.push({
          lineNumber: row.lineNumber,
          message: `"${column}" conflicts with row ${existing.firstLineNumber} for pool_key "${key}".`
        });
      }
    }

    if (team) {
      existing.teams.push(team);
    }
  }

  const eventPools = [...pools.values()].map((pool) => buildImportedPool(pool, now, errors, warnings));
  const event = sanitizeEvent(
    {
      code: eventCodes[0] ?? '',
      name: eventNames[0] ?? eventCodes[0] ?? '',
      pools: eventPools,
      activePoolId: eventPools[0]?.id ?? null,
      updatedAt: now
    },
    eventCodes[0] || 'IMPORT-ERROR'
  );

  event.activePoolId = eventPools[0]?.id ?? null;

  return { event, errors, warnings };
}

function normalizeImportRow(row) {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const values = {};
  const source = row.values && typeof row.values === 'object' ? row.values : {};

  for (const header of CSV_IMPORT_HEADERS) {
    values[header] = typeof source[header] === 'string' ? source[header].trim() : '';
  }

  return {
    lineNumber: Number.isInteger(row.lineNumber) && row.lineNumber > 0 ? row.lineNumber : null,
    values
  };
}

function normalizeImportCode(value, errors) {
  try {
    return normalizeEventCode(value);
  } catch (error) {
    errors.push({ lineNumber: null, message: error.message });
    return '';
  }
}

function importSettingsFor(row) {
  return IMPORT_POOL_SETTING_COLUMNS.reduce((settings, column) => {
    settings[column] = row.values[column] ?? '';
    return settings;
  }, {});
}

function importTeamFor(row) {
  const seed = integerOrNull(row.values.seed);

  if (seed == null) {
    return null;
  }

  const name = row.values.team_name ?? '';

  return {
    seed,
    name,
    normalizedName: name.trim().replace(/\s+/g, ' ').toLowerCase(),
    lineNumber: row.lineNumber
  };
}

function buildImportedPool(pool, now, errors, warnings) {
  const teamCount = integerOrNull(pool.settings.team_count) ?? 0;
  const gamesPerMatch = integerOrNull(pool.settings.games_per_match) ?? 2;
  const targetScore = integerOrNull(pool.settings.target_score) ?? defaultTargetScore(teamCount);
  const pointCap = pool.settings.point_cap ? integerOrNull(pool.settings.point_cap) : null;
  const seeds = new Set();
  const names = new Set();

  if (!DIVISION_OPTIONS.includes(pool.settings.division)) {
    errors.push({ lineNumber: pool.firstLineNumber, message: `Unknown division "${pool.settings.division}".` });
  }

  if (!SUPPORTED_TEAM_COUNTS.has(teamCount)) {
    errors.push({ lineNumber: pool.firstLineNumber, message: '"team_count" must be one of 3, 4, 5, 6, or 7.' });
  }

  if (pointCap != null && pointCap < targetScore) {
    errors.push({
      lineNumber: pool.firstLineNumber,
      message: '"point_cap" must be greater than or equal to target_score.'
    });
  }

  if (!pool.settings.games_per_match) {
    warnings.push({ lineNumber: pool.firstLineNumber, message: 'Blank games_per_match will default to 2.' });
  }

  if (!pool.settings.target_score) {
    warnings.push({
      lineNumber: pool.firstLineNumber,
      message: `Blank target_score will default to ${defaultTargetScore(teamCount)}.`
    });
  }

  if (!pool.settings.point_cap) {
    warnings.push({ lineNumber: pool.firstLineNumber, message: 'Blank point_cap means no cap.' });
  }

  if (pool.settings.schedule_preset && pool.settings.schedule_preset !== 'default') {
    errors.push({ lineNumber: pool.firstLineNumber, message: 'Only schedule_preset "default" is supported in v1.' });
  }

  for (const team of pool.teams) {
    if (seeds.has(team.seed)) {
      errors.push({ lineNumber: team.lineNumber, message: `Duplicate seed ${team.seed} in pool_key "${pool.key}".` });
    }

    seeds.add(team.seed);

    if (names.has(team.normalizedName)) {
      warnings.push({ lineNumber: team.lineNumber, message: `Duplicate team_name "${team.name}".` });
    }

    names.add(team.normalizedName);
  }

  for (let seed = 1; seed <= teamCount; seed += 1) {
    if (!seeds.has(seed)) {
      errors.push({ lineNumber: pool.firstLineNumber, message: `Missing seed ${seed} in pool_key "${pool.key}".` });
    }
  }

  if (pool.teams.length > teamCount) {
    errors.push({
      lineNumber: pool.firstLineNumber,
      message: `More than ${teamCount} teams in pool_key "${pool.key}".`
    });
  }

  if (pool.teams.length < teamCount) {
    errors.push({
      lineNumber: pool.firstLineNumber,
      message: `Fewer than ${teamCount} teams in pool_key "${pool.key}".`
    });
  }

  return {
    id: createId(),
    title: pool.settings.pool_title || 'Pool',
    category: 'Men',
    division: pool.settings.division,
    teamCount,
    gamesPerMatch,
    targetScore,
    pointCap,
    editable: true,
    matchStartTimerMinutes: 10,
    courtNumbers: [],
    nextMatchStartAt: null,
    nextMatchStartSourceMatchId: null,
    teams: pool.teams.map(({ seed, name }) => ({ seed, name })).sort((left, right) => left.seed - right.seed),
    matches: createTemplateMatches(teamCount, gamesPerMatch, now),
    seededPoolSource: null,
    imagePreview: null,
    updatedAt: now
  };
}

function createTemplateMatches(teamCount, gamesPerMatch, now) {
  const rows = STANDARD_SCHEDULES[teamCount] ?? [];

  return rows.map(([teamASeed, teamBSeed, refSeed]) => ({
    id: createId(),
    courtNumber: null,
    refSeed,
    teamASeed,
    teamBSeed,
    games: Array.from({ length: gamesPerMatch }, () => ({
      scoreA: 0,
      scoreB: 0,
      final: false
    })),
    final: false,
    updatedAt: now
  }));
}

function integerOrNull(value) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null;
}

function uniqueNonEmpty(values) {
  return [...new Set(values.map((value) => (typeof value === 'string' ? value.trim() : '')).filter(Boolean))];
}

function stripEventImages(event) {
  return {
    ...event,
    pools: event.pools.map((pool) => ({
      ...pool,
      imagePreview: null
    }))
  };
}

function publicEvent(event) {
  const eventWithoutImages = stripEventImages(event);
  const pools = eventWithoutImages.pools.filter((pool) => !pool.hidden);
  const activePoolId = pools.some((pool) => pool.id === eventWithoutImages.activePoolId)
    ? eventWithoutImages.activePoolId
    : (pools[0]?.id ?? null);

  return {
    ...eventWithoutImages,
    pools,
    playoffs: eventWithoutImages.playoffs.filter((playoff) => playoff.published),
    activePoolId
  };
}

function stripPoolImage(pool) {
  return {
    ...pool,
    imagePreview: null
  };
}

function requireAdmin(request) {
  const configuredPasswords = adminPasswords();
  const providedPassword = adminPasswordFromRequest(request);

  if (configuredPasswords.length === 0) {
    throw httpError(503, 'Admin password is not configured.', 'ERR_ADMIN_NOT_CONFIGURED');
  }

  if (!providedPassword || !configuredPasswords.includes(providedPassword)) {
    throw httpError(401, 'Admin sign-in required.', 'ERR_ADMIN_REQUIRED');
  }
}

function isAdminRequest(request) {
  const configuredPasswords = adminPasswords();
  const providedPassword = adminPasswordFromRequest(request);

  return Boolean(providedPassword && configuredPasswords.includes(providedPassword));
}

function adminPasswords() {
  return [...splitAdminPasswords(process.env.ADMIN_PASSWORD), ...splitAdminPasswords(process.env.ADMIN_PASSWORDS)];
}

function splitAdminPasswords(value) {
  return String(value ?? '')
    .split(/[\n,]/)
    .map((password) => password.trim())
    .filter(Boolean);
}

function adminPasswordFromRequest(request) {
  const header = request.headers['x-admin-password'];

  if (Array.isArray(header)) {
    return header[0] ?? '';
  }

  return typeof header === 'string' ? header : '';
}

async function readJson(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function clampWholeNumber(value, min, max) {
  return Math.min(max, Math.max(min, wholeNumber(value)));
}

async function readPoolSheetOcr(imageDataUrl) {
  const content = dataUrlToBase64(imageDataUrl);
  const client = googleVisionClient();
  const [result] = await client.documentTextDetection({
    image: { content }
  });
  const text = result.fullTextAnnotation?.text ?? result.textAnnotations?.[0]?.description ?? '';

  return {
    text,
    lines: extractOcrLines(result.fullTextAnnotation)
  };
}

function extractOcrLines(fullTextAnnotation) {
  const lines = [];

  for (const page of fullTextAnnotation?.pages ?? []) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        const words = (paragraph.words ?? []).map(normalizeVisionWord).filter(Boolean);

        if (words.length === 0) {
          continue;
        }

        lines.push(...groupWordsIntoLines(words));
      }
    }
  }

  return lines.sort((left, right) => left.bounds.y - right.bounds.y || left.bounds.x - right.bounds.x);
}

function normalizeVisionWord(word) {
  const text = (word.symbols ?? []).map((symbol) => symbol.text ?? '').join('');
  const bounds = boundsFromVertices(word.boundingBox?.vertices ?? []);

  if (!text.trim() || !bounds) {
    return null;
  }

  return {
    text,
    bounds,
    confidence: typeof word.confidence === 'number' ? word.confidence : null
  };
}

function groupWordsIntoLines(words) {
  const sortedWords = [...words].sort(
    (left, right) => lineCenter(left) - lineCenter(right) || left.bounds.x - right.bounds.x
  );
  const groups = [];

  for (const word of sortedWords) {
    const center = lineCenter(word);
    const existing = groups.find((group) => Math.abs(group.center - center) <= Math.max(8, group.height * 0.6));

    if (existing) {
      existing.words.push(word);
      existing.center = (existing.center + center) / 2;
      existing.height = Math.max(existing.height, word.bounds.height);
    } else {
      groups.push({
        center,
        height: word.bounds.height,
        words: [word]
      });
    }
  }

  return groups.map((group) => {
    const lineWords = group.words.sort((left, right) => left.bounds.x - right.bounds.x);
    const bounds = mergeBounds(lineWords.map((word) => word.bounds));

    return {
      text: lineWords.map((word) => word.text).join(' '),
      bounds,
      confidence: averageConfidence(lineWords)
    };
  });
}

function lineCenter(word) {
  return word.bounds.y + word.bounds.height / 2;
}

function boundsFromVertices(vertices) {
  const xs = vertices.map((vertex) => vertex.x).filter((value) => typeof value === 'number');
  const ys = vertices.map((vertex) => vertex.y).filter((value) => typeof value === 'number');

  if (xs.length === 0 || ys.length === 0) {
    return null;
  }

  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

function mergeBounds(boundsList) {
  const left = Math.min(...boundsList.map((bounds) => bounds.x));
  const top = Math.min(...boundsList.map((bounds) => bounds.y));
  const right = Math.max(...boundsList.map((bounds) => bounds.x + bounds.width));
  const bottom = Math.max(...boundsList.map((bounds) => bounds.y + bounds.height));

  return {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top
  };
}

function averageConfidence(words) {
  const confidences = words.map((word) => word.confidence).filter((confidence) => typeof confidence === 'number');

  if (confidences.length === 0) {
    return null;
  }

  return confidences.reduce((sum, confidence) => sum + confidence, 0) / confidences.length;
}

function googleVisionClient() {
  if (visionClient) {
    return visionClient;
  }

  const credentialsJson =
    process.env.GOOGLE_CLOUD_VISION_CREDENTIALS_JSON ?? process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
  const options = {};

  if (credentialsJson) {
    try {
      options.credentials = JSON.parse(credentialsJson);
      options.projectId = process.env.GOOGLE_CLOUD_PROJECT_ID ?? options.credentials.project_id;
    } catch {
      throw httpError(503, 'Google Cloud Vision credentials JSON is invalid.', 'ERR_GOOGLE_VISION_CONFIG');
    }
  }

  visionClient = new vision.ImageAnnotatorClient(options);
  return visionClient;
}

function dataUrlToBase64(imageDataUrl) {
  if (typeof imageDataUrl !== 'string' || !imageDataUrl.trim()) {
    throw httpError(400, 'Pool Sheet image is required.', 'ERR_IMAGE_REQUIRED');
  }

  const match = imageDataUrl.match(/^data:image\/[a-z0-9.+-]+;base64,(.+)$/i);
  const base64 = match?.[1] ?? imageDataUrl;

  if (!/^[a-z0-9+/=\s]+$/i.test(base64)) {
    throw httpError(400, 'Pool Sheet image must be base64 encoded.', 'ERR_IMAGE_INVALID');
  }

  return base64.replace(/\s+/g, '');
}

function defaultTargetScore(teamCount) {
  return teamCount === 4 ? 15 : 11;
}

function defaultCap(teamCount) {
  return defaultTargetScore(teamCount) === 11 ? 13 : 17;
}

function nullableInteger(value, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : null;
}

function parseCourtNumbers(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set();
  const courtNumbers = [];

  for (const item of value) {
    const number = Number(item);

    if (Number.isInteger(number) && number >= 1 && number <= 99 && !seen.has(number)) {
      seen.add(number);
      courtNumbers.push(number);
    }
  }

  return courtNumbers;
}

function wholeNumber(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

function createId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function httpError(statusCode, message, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function empty(response, status = 204) {
  response.writeHead(status, corsHeaders());
  response.end();
}

function json(response, body, status = 200, extraHeaders = {}) {
  response.writeHead(status, {
    ...corsHeaders(),
    'cache-control': 'no-store, max-age=0',
    'content-type': 'application/json',
    expires: '0',
    pragma: 'no-cache',
    vary: 'x-admin-password',
    ...extraHeaders
  });
  response.end(JSON.stringify(body, null, 2));
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,x-admin-password'
  };
}
