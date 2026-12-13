/**
 * ESPN API Helper
 *
 * ESPN provides free, public API endpoints for sports data.
 * No authentication required.
 *
 * Base URL: https://site.api.espn.com/apis/site/v2/sports/{sport}/{league}/
 */

const ESPN_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports';

// Supported sports and their leagues
export const ESPN_SPORTS = {
  football: {
    name: 'Football',
    leagues: {
      nfl: { name: 'NFL', slug: 'nfl' },
      'college-football': { name: 'NCAA Football', slug: 'college-football' },
      xfl: { name: 'XFL', slug: 'xfl' },
      ufl: { name: 'UFL', slug: 'ufl' },
      cfl: { name: 'CFL (Canadian)', slug: 'cfl' },
    }
  },
  basketball: {
    name: 'Basketball',
    leagues: {
      nba: { name: 'NBA', slug: 'nba' },
      wnba: { name: 'WNBA', slug: 'wnba' },
      'mens-college-basketball': { name: 'NCAA Men\'s Basketball', slug: 'mens-college-basketball' },
      'womens-college-basketball': { name: 'NCAA Women\'s Basketball', slug: 'womens-college-basketball' },
    }
  },
  baseball: {
    name: 'Baseball',
    leagues: {
      mlb: { name: 'MLB', slug: 'mlb' },
    }
  },
  hockey: {
    name: 'Hockey',
    leagues: {
      nhl: { name: 'NHL', slug: 'nhl' },
    }
  },
  soccer: {
    name: 'Soccer',
    leagues: {
      'usa.1': { name: 'MLS', slug: 'usa.1' },
      'eng.1': { name: 'Premier League', slug: 'eng.1' },
      'esp.1': { name: 'La Liga', slug: 'esp.1' },
      'ger.1': { name: 'Bundesliga', slug: 'ger.1' },
      'ita.1': { name: 'Serie A', slug: 'ita.1' },
      'fra.1': { name: 'Ligue 1', slug: 'fra.1' },
      'uefa.champions': { name: 'UEFA Champions League', slug: 'uefa.champions' },
      'uefa.europa': { name: 'UEFA Europa League', slug: 'uefa.europa' },
      'fifa.world': { name: 'FIFA World Cup', slug: 'fifa.world' },
    }
  },
  racing: {
    name: 'Racing',
    leagues: {
      f1: { name: 'Formula 1', slug: 'f1' },
      irl: { name: 'IndyCar', slug: 'irl' },
      'nascar-premier': { name: 'NASCAR Cup Series', slug: 'nascar-premier' },
      'nascar-secondary': { name: 'NASCAR Xfinity Series', slug: 'nascar-secondary' },
      'nascar-truck': { name: 'NASCAR Truck Series', slug: 'nascar-truck' },
    }
  },
  mma: {
    name: 'MMA',
    leagues: {
      ufc: { name: 'UFC', slug: 'ufc' },
    }
  },
  golf: {
    name: 'Golf',
    leagues: {
      pga: { name: 'PGA Tour', slug: 'pga' },
    }
  },
  tennis: {
    name: 'Tennis',
    leagues: {
      atp: { name: 'ATP', slug: 'atp' },
      wta: { name: 'WTA', slug: 'wta' },
    }
  }
} as const;

// Type definitions for ESPN API responses
export interface ESPNEvent {
  id: string;
  uid: string;
  date: string;
  name: string;
  shortName: string;
  season?: {
    year: number;
    type: number;
  };
  competitions?: ESPNCompetition[];
  status?: {
    type: {
      id: string;
      name: string;
      state: string;
      completed: boolean;
    };
  };
  links?: { href: string; text: string }[];
}

export interface ESPNCompetition {
  id: string;
  date: string;
  type?: {
    id: string;
    abbreviation?: string;
    text?: string;
  };
  venue?: {
    id: string;
    fullName: string;
    address?: {
      city: string;
      state?: string;
      country?: string;
    };
  };
  competitors: ESPNCompetitor[];
  broadcasts?: { names: string[] }[];
}

export interface ESPNCompetitor {
  id: string;
  uid: string;
  type: string;
  order: number;
  homeAway: 'home' | 'away';
  winner?: boolean;
  team?: ESPNTeam;
  score?: string;
}

export interface ESPNTeam {
  id: string;
  uid?: string;
  location?: string;
  name?: string;
  abbreviation?: string;
  displayName: string;
  shortDisplayName?: string;
  color?: string;
  alternateColor?: string;
  logo?: string;
  logos?: { href: string; width: number; height: number }[];
}

export interface ESPNScoreboardResponse {
  leagues?: {
    id: string;
    name: string;
    abbreviation: string;
    calendar?: string[];
  }[];
  events: ESPNEvent[];
}

export interface ESPNTeamsResponse {
  sports: {
    leagues: {
      teams: { team: ESPNTeam }[];
    }[];
  }[];
}

/**
 * A single notifiable session.
 *
 * Most leagues have one session per event (an NFL game, an MLB game), but
 * racing events are weekends: one ESPN "event" carries several competitions
 * (FP1, FP2, FP3, Qualifying, Race). The event's own `date` is the *first*
 * session, so scheduling off `event.date` pings people for Friday practice.
 * We flatten to sessions and let callers pick which ones matter.
 */
export type SessionType = 'practice' | 'qualifying' | 'sprint' | 'race' | 'standard';

export interface ScheduledSession {
  /** Competition id when the event has real sessions, else the event id. */
  id: string;
  /** Display name, suffixed with the session when there is more than one. */
  name: string;
  date: string;
  sessionType: SessionType;
  /** ESPN's own label, e.g. "FP1", "Qual", "Race". Undefined for plain fixtures. */
  sessionLabel?: string;
}

/**
 * Session types that are worth a notification. Practice and qualifying are
 * deliberately excluded: the race is the event people set an alarm for.
 */
export const NOTIFIED_SESSION_TYPES: SessionType[] = ['race', 'standard'];

/**
 * Classify an ESPN competition type into a session type.
 *
 * ESPN's `type.id` is not reliable on its own - a practice session and a
 * standard NFL fixture are both id "1" - so the abbreviation leads.
 */
export function classifySession(competition: ESPNCompetition): SessionType {
  const abbr = (competition.type?.abbreviation || '').toUpperCase();

  if (!abbr || abbr === 'STD') return 'standard';
  if (abbr.startsWith('FP') || abbr.startsWith('PRAC')) return 'practice';
  if (abbr.startsWith('SPRINT')) {
    // "SprintQual" is qualifying for the sprint, not a race.
    return abbr.includes('QUAL') ? 'qualifying' : 'sprint';
  }
  if (abbr.includes('QUAL')) return 'qualifying';
  if (abbr.startsWith('RACE')) return 'race';

  return 'standard';
}

/**
 * Flatten an ESPN event into its notifiable sessions.
 *
 * Single-competition events (every stick-and-ball league, plus NASCAR and
 * IndyCar, which expose only the race) come back unchanged so behaviour there
 * is identical to reading `event.date`.
 */
export function toSessions(event: ESPNEvent): ScheduledSession[] {
  const competitions = event.competitions || [];

  // No competition detail, or a single untyped one: the event *is* the session.
  if (competitions.length <= 1) {
    return [{
      id: event.id,
      name: event.name,
      date: event.date,
      sessionType: competitions.length === 1 ? classifySession(competitions[0]) : 'standard'
    }];
  }

  return competitions.map(competition => {
    const sessionType = classifySession(competition);
    const label = competition.type?.abbreviation;

    return {
      id: competition.id || `${event.id}-${sessionType}`,
      name: label ? `${event.name} - ${label}` : event.name,
      date: competition.date || event.date,
      sessionType,
      sessionLabel: label
    };
  });
}

/**
 * Flatten to sessions and keep only the ones worth notifying for.
 */
export function toNotifiableSessions(event: ESPNEvent): ScheduledSession[] {
  return toSessions(event).filter(s => NOTIFIED_SESSION_TYPES.includes(s.sessionType));
}

/**
 * Fetch scoreboard/schedule for a league
 */
export async function getScoreboard(sport: string, league: string, date?: string): Promise<ESPNScoreboardResponse> {
  let url = `${ESPN_BASE_URL}/${sport}/${league}/scoreboard`;
  if (date) {
    url += `?dates=${date}`;
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ESPN API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

/**
 * Fetch all teams for a league
 */
export async function getTeams(sport: string, league: string): Promise<ESPNTeam[]> {
  const url = `${ESPN_BASE_URL}/${sport}/${league}/teams`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ESPN API error: ${response.status} ${response.statusText}`);
  }

  const data: ESPNTeamsResponse = await response.json();

  // Extract teams from nested structure
  const teams: ESPNTeam[] = [];
  for (const sportData of data.sports || []) {
    for (const leagueData of sportData.leagues || []) {
      for (const teamEntry of leagueData.teams || []) {
        if (teamEntry.team) {
          teams.push(teamEntry.team);
        }
      }
    }
  }

  return teams;
}

/**
 * Fetch schedule for a specific team
 *
 * Soccer schedules list only played matches unless fixtures are requested;
 * every other sport returns the whole season either way.
 */
export async function getTeamSchedule(sport: string, league: string, teamId: string): Promise<ESPNEvent[]> {
  const query = sport === 'soccer' ? '?fixture=true' : '';
  const url = `${ESPN_BASE_URL}/${sport}/${league}/teams/${teamId}/schedule${query}`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`ESPN API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  return data.events || [];
}

/**
 * Search teams by name within a league
 */
export async function searchTeams(sport: string, league: string, query: string): Promise<ESPNTeam[]> {
  const teams = await getTeams(sport, league);
  const queryLower = query.toLowerCase();

  return teams.filter(team =>
    team.displayName.toLowerCase().includes(queryLower) ||
    team.name?.toLowerCase().includes(queryLower) ||
    team.abbreviation?.toLowerCase().includes(queryLower) ||
    team.location?.toLowerCase().includes(queryLower)
  );
}

/**
 * Upcoming sessions for a league.
 *
 * Returns sessions rather than events so that a race weekend contributes only
 * its race, not its practice sessions.
 */
export async function getUpcomingEvents(sport: string, league: string): Promise<ScheduledSession[]> {
  const scoreboard = await getScoreboard(sport, league);
  return upcomingSessions(scoreboard.events || []);
}

/** How many days ahead to scan the league scoreboard for a team's matches. */
const SCOREBOARD_LOOKAHEAD_DAYS = 7;

/** ESPN's season type for preseason and spring training, which team schedules leave out. */
const PRESEASON_TYPE = 1;

/** ESPN keys scoreboard days to US Eastern time, as YYYYMMDD. */
function scoreboardDate(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replace(/-/g, '');
}

/**
 * A team's matches as listed on the league scoreboard.
 *
 * Playoff games are scheduled round by round and can be missing from the team
 * schedule right up to kickoff, while the scoreboard has them.
 */
async function getTeamScoreboardEvents(sport: string, league: string, teamId: string): Promise<ESPNEvent[]> {
  const dates: (string | undefined)[] = [undefined];
  for (let day = 0; day <= SCOREBOARD_LOOKAHEAD_DAYS; day++) {
    dates.push(scoreboardDate(new Date(Date.now() + day * 24 * 60 * 60 * 1000)));
  }

  const scoreboards = await Promise.all(
    dates.map(date => getScoreboard(sport, league, date).catch(() => ({ events: [] as ESPNEvent[] })))
  );

  return scoreboards
    .flatMap(scoreboard => scoreboard.events || [])
    .filter(event => event.season?.type !== PRESEASON_TYPE)
    .filter(event => event.competitions?.some(competition =>
      competition.competitors?.some(competitor => competitor.id === teamId || competitor.team?.id === teamId)
    ));
}

/**
 * Upcoming sessions for a specific team.
 */
export async function getUpcomingTeamEvents(sport: string, league: string, teamId: string): Promise<ScheduledSession[]> {
  const [events, scoreboardEvents] = await Promise.all([
    getTeamSchedule(sport, league, teamId),
    getTeamScoreboardEvents(sport, league, teamId)
  ]);

  const known = new Set(events.map(event => event.id));
  events.push(...scoreboardEvents.filter(event => !known.has(event.id) && known.add(event.id)));

  return upcomingSessions(events);
}

function upcomingSessions(events: ESPNEvent[]): ScheduledSession[] {
  const now = new Date();

  return events
    .flatMap(toNotifiableSessions)
    .filter(session => new Date(session.date) >= now);
}

/**
 * Get list of available sports
 */
export function getSports(): { id: string; name: string }[] {
  return Object.entries(ESPN_SPORTS).map(([id, data]) => ({
    id,
    name: data.name
  }));
}

/**
 * Get leagues for a sport
 */
export function getLeagues(sport: string): { id: string; name: string; slug: string }[] {
  const sportData = ESPN_SPORTS[sport as keyof typeof ESPN_SPORTS];
  if (!sportData) return [];

  return Object.entries(sportData.leagues).map(([id, data]) => ({
    id,
    name: data.name,
    slug: data.slug
  }));
}

/**
 * Check if a sport/league combination is valid
 */
export function isValidSportLeague(sport: string, league: string): boolean {
  const sportData = ESPN_SPORTS[sport as keyof typeof ESPN_SPORTS];
  if (!sportData) return false;
  return league in sportData.leagues;
}
