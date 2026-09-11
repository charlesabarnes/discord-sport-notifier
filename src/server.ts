import express from 'express';
import { engine } from 'express-handlebars';
import bodyParser from 'body-parser';
import * as dotenv from 'dotenv';
import passport from 'passport';
import { Strategy as DiscordStrategy } from 'passport-discord';
import session from 'express-session';
import MongoStore from 'connect-mongo';
import { Client, GatewayIntentBits, ColorResolvable, PermissionFlagsBits } from 'discord.js';
import mongoose from 'mongoose';
import { randomBytes } from 'crypto';

// Import new ESPN models (separate collections)
import ESPNTeam from './models/ESPNTeam';
import ESPNLeague from './models/ESPNLeague';

// Import ESPN API helper
import { getSports, getLeagues, getTeams, searchTeams, ESPN_SPORTS } from './libs/espn';

dotenv.config();

const app = express();
const PORT = process.env.UI_PORT || 3000;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
// Get base URL or use localhost as fallback
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const CALLBACK_URL = process.env.DISCORD_CALLBACK_URL || `${BASE_URL}/auth/discord/callback`;

// Check if Discord OAuth credentials are set
const DISCORD_OAUTH_ENABLED = !!(CLIENT_ID && CLIENT_SECRET);
// The previous fallback was a literal in this public repo, which meant anyone
// could forge a session cookie. An ephemeral random key is strictly better:
// worst case, a restart signs everyone out.
const SESSION_SECRET = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set - using a random key. Sessions will not survive a restart.');
}
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/discord-sport-notifier';

// Connect to MongoDB
mongoose.connect(MONGODB_URI)
  .then(() => console.log('Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));

// Discord client for API calls
const discordClient = new Client({ 
  intents: [
    GatewayIntentBits.Guilds, 
    GatewayIntentBits.GuildMessages
  ] 
});

// Configure handlebars
app.engine('handlebars', engine({ 
  defaultLayout: 'main',
  helpers: {
    eq: function(v1: any, v2: any) {
      return v1 === v2;
    },
    neq: function(v1: any, v2: any) {
      return v1 !== v2;
    },
    and: function(v1: any, v2: any) {
      return v1 && v2;
    },
    or: function(v1: any, v2: any) {
      return v1 || v2;
    },
    firstChar: function(text: string) {
      return text && text.length > 0 ? text.charAt(0) : '';
    },
    /**
     * Serialise server data for a <script type="application/json"> block.
     * `<` is escaped so a guild name can never close the tag early.
     */
    json: function(value: any) {
      return JSON.stringify(value ?? null).replace(/</g, '\\u003c');
    }
  }
}));
app.set('view engine', 'handlebars');
app.set('views', './views');

// Configure session
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ 
    mongoUrl: MONGODB_URI,
    ttl: 14 * 24 * 60 * 60, // 14 days
    autoRemove: 'native'
  }),
  cookie: {
    maxAge: 14 * 24 * 60 * 60 * 1000, // 14 days
    secure: process.env.NODE_ENV === 'production'
  }
}));

// Configure passport
app.use(passport.initialize());
app.use(passport.session());

passport.serializeUser((user, done) => {
  done(null, user);
});

passport.deserializeUser((obj: any, done) => {
  done(null, obj);
});

// Configure Discord strategy if OAuth credentials are available
if (DISCORD_OAUTH_ENABLED) {
  console.log('Discord OAuth is enabled');
  passport.use(new DiscordStrategy({
    clientID: CLIENT_ID!,
    clientSecret: CLIENT_SECRET!,
    callbackURL: CALLBACK_URL,
    scope: ['identify', 'guilds']
  }, (accessToken: string, refreshToken: string, profile: any, done: any) => {
    // Store the access token for API calls
    profile.accessToken = accessToken;
    return done(null, profile);
  }));
} else {
  console.warn('Discord OAuth is disabled - CLIENT_ID and CLIENT_SECRET not configured');
}

// Configure middleware
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(express.static('public'));

// Authentication middleware
// Using type augmentation for passport
declare global {
  namespace Express {
    interface User {
      id: string;
      username: string;
      avatar: string;
      accessToken: string;
      guilds?: any[];
    }
  }
}

function isAuthenticated(req: any, res: any, next: any) {
  // If Discord OAuth is disabled, skip authentication
  if (!DISCORD_OAUTH_ENABLED) {
    return next();
  }
  
  // Otherwise check authentication
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }
  
  res.redirect('/login');
}

/** API equivalent of isAuthenticated: 401 instead of a redirect to /login. */
function isAuthenticatedApi(req: any, res: any, next: any) {
  if (!DISCORD_OAUTH_ENABLED) {
    return next();
  }

  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }

  return res.status(401).json({ error: 'Not authenticated' });
}

const MANAGE_GUILD = 0x20;
const GUILD_CACHE_TTL_MS = 60 * 1000;
const guildCache = new Map<string, { guilds: any[]; expires: number }>();

/** Discord's /users/@me/guilds is slow and rate limited; cache it briefly. */
async function getGuildsCached(userId: string, accessToken: string): Promise<any[]> {
  const cached = guildCache.get(userId);
  if (cached && cached.expires > Date.now()) {
    return cached.guilds;
  }

  const guilds = await getGuilds(accessToken);
  const list = Array.isArray(guilds) ? guilds : [];
  guildCache.set(userId, { guilds: list, expires: Date.now() + GUILD_CACHE_TTL_MS });
  return list;
}

/**
 * Confirm the caller can administer the guild they are writing to.
 *
 * Without this, any authenticated user could add or remove notifications on
 * any server just by passing someone else's guildId.
 */
async function canManageGuild(req: any, guildId: string): Promise<boolean> {
  if (!DISCORD_OAUTH_ENABLED) {
    return true;
  }

  const user = req.user;
  if (!user?.accessToken || !guildId) {
    return false;
  }

  const guilds = await getGuildsCached(user.id, user.accessToken);
  const guild = guilds.find((g: any) => g.id === guildId);
  if (!guild) {
    return false;
  }

  return guild.owner === true || (Number(guild.permissions) & MANAGE_GUILD) === MANAGE_GUILD;
}

/** Middleware form: reads guildId from the body or the query string. */
function requiresGuildAccess(req: any, res: any, next: any) {
  const guildId = req.params?.guildId || req.body?.guildId || (req.query?.guildId as string);

  if (!guildId) {
    return res.status(400).json({ error: 'guildId is required' });
  }

  canManageGuild(req, guildId)
    .then(allowed => {
      if (!allowed) {
        return res.status(403).json({ error: 'You do not have permission to manage this server' });
      }
      return next();
    })
    .catch(error => {
      console.error('Guild permission check failed:', error);
      res.status(500).json({ error: 'Failed to verify server permissions' });
    });
}

// Connect Discord client using the bot token if available
let discordBotStatus = "Not connected";

if (process.env.DISCORD_TOKEN) {
  discordClient.login(process.env.DISCORD_TOKEN)
    .then(() => {
      console.log('Discord client connected');
      discordBotStatus = "Connected";
    })
    .catch(err => {
      console.error('Failed to connect Discord client:', err);
      discordBotStatus = "Connection failed";
    });
} else {
  console.warn('DISCORD_TOKEN not provided - Discord client connection disabled');
  discordBotStatus = "No token provided";
}

// Discord API wrapper functions
async function getGuilds(accessToken: string) {
  try {
    const response = await fetch('https://discord.com/api/users/@me/guilds', {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });
    
    if (!response.ok) {
      throw new Error(`Failed to fetch guilds: ${response.statusText}`);
    }
    
    return await response.json();
  } catch (error) {
    console.error('Error fetching guilds:', error);
    return [];
  }
}

// Get channels and roles for a specific guild
async function getGuildData(guildId: string) {
  // If Discord client is not available or token missing
  if (!process.env.DISCORD_TOKEN || !discordClient.isReady()) {
    console.warn('Discord client not ready when fetching guild data');
    return { 
      channels: [], 
      roles: [],
      error: "Discord bot not connected. Please make sure the DISCORD_TOKEN is configured." 
    };
  }
  
  try {
    // Check if the bot is a member of the guild
    const guild = await discordClient.guilds.fetch(guildId).catch(error => {
      if (error.code === 10004) { // Unknown Guild error
        throw new Error("Bot is not a member of this server. Please add the bot to your Discord server.");
      }
      throw error;
    });
    
    const [channels, roles, me] = await Promise.all([
      guild.channels.fetch(),
      guild.roles.fetch(),
      guild.members.fetchMe()
    ]);

    return {
      channels: channels.filter(c => c?.type === 0).map(c => ({
        id: c!.id,
        name: c!.name
      })),
      roles: roles
        .filter(r => !r.managed && r.name !== '@everyone')
        .sort((a, b) => b.position - a.position)
        .map(r => ({
          id: r.id,
          name: r.name,
          color: r.hexColor,
          mentionable: r.mentionable,
          // Roles above the bot cannot be edited by it.
          editable: r.position < me.roles.highest.position
        })),
      // Lets the UI explain why role creation is unavailable instead of
      // surfacing a bare 403 after the user fills in the form.
      botPermissions: {
        canManageRoles: me.permissions.has(PermissionFlagsBits.ManageRoles),
        canMentionAllRoles: me.permissions.has(PermissionFlagsBits.MentionEveryone)
      }
    };
  } catch (error: any) {
    console.error('Error fetching guild data:', error);
    return { 
      channels: [], 
      roles: [],
      error: error.message || "Failed to fetch guild data" 
    };
  }
}

// Interface for config structure
interface ConfigTeam {
  teamId: string;
  sport: string;
  leagueSlug: string;
  notifyRoleId: string;
  channelId: string;
}

interface ConfigLeague {
  leagueId: string;
  sport: string;
  notifyRoleId: string;
  channelId: string;
  excludedWords?: string[];
}

interface Config {
  teams: ConfigTeam[];
  leagues: ConfigLeague[];
}

// Configuration helper functions - using new ESPN collections
async function getConfig(): Promise<Config> {
  try {
    // Use new ESPN collections
    const teams = await ESPNTeam.find({});
    const leagues = await ESPNLeague.find({});

    return {
      teams: teams.map(team => ({
        teamId: team.teamId,
        sport: team.sport,
        leagueSlug: team.leagueSlug,
        notifyRoleId: team.notifyRoleId,
        channelId: team.channelId
      })),
      leagues: leagues.map(league => ({
        leagueId: league.leagueId,
        sport: league.sport,
        notifyRoleId: league.notifyRoleId,
        channelId: league.channelId,
        excludedWords: league.excludedWords
      }))
    };
  } catch (error) {
    console.error('Error reading ESPN config from MongoDB:', error);
    // Return empty config if error
    return { teams: [], leagues: [] };
  }
}

// Auth routes
app.get('/login', (req, res) => {
  if (!DISCORD_OAUTH_ENABLED) {
    // If OAuth is disabled, redirect to direct config page
    return res.redirect('/config-direct');
  }
  
  res.render('login', {
    title: 'Login with Discord',
    layout: 'auth'
  });
});

// Direct config access when OAuth is disabled
app.get('/config-direct', async (req, res) => {
  const config = await getConfig();
  
  res.render('config-direct', {
    config: config
  });
});

// Only add OAuth routes if enabled
if (DISCORD_OAUTH_ENABLED) {
  app.get('/auth/discord', passport.authenticate('discord'));
  
  app.get('/auth/discord/callback', 
    passport.authenticate('discord', { 
      failureRedirect: '/login' 
    }), 
    (req, res) => {
      res.redirect('/');
    }
  );
  
  app.get('/logout', (req, res) => {
    req.logout((err) => {
      if (err) { return res.redirect('/'); }
      res.redirect('/login');
    });
  });
}

// Protected routes
app.get('/', isAuthenticated, async (req, res) => {
  const config = await getConfig();
  
  // If OAuth is disabled, redirect to direct config
  if (!DISCORD_OAUTH_ENABLED) {
    return res.redirect('/config-direct');
  }
  
  // Get user's guilds
  const user = req.user as any;
  const guilds = await getGuilds(user.accessToken);
  
  res.render('home', { 
    user: user,
    guilds: guilds,
    config: config,
    discordBotStatus: discordBotStatus
  });
  return;
});

// API routes for config management
app.get('/api/config', isAuthenticatedApi, async (req, res) => {
  try {
    const config = await getConfig();
    res.json(config);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve configuration' });
  }
});

// Legacy config endpoint - now redirects to use the Teams and Leagues APIs directly
app.post('/api/config', (req, res) => {
  return res.status(410).json({ 
    error: 'This endpoint is deprecated. Use /api/teams and /api/leagues endpoints instead.',
    message: 'The application now uses MongoDB directly and no longer uses config.json'
  });
});

// Team-specific endpoints (using new ESPN collections)
app.post('/api/teams', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const { teamId, teamName, teamLogo, sport, leagueSlug, notifyRoleId, channelId, guildId } = req.body;

    // Create new team in ESPN collection
    const newTeam = new ESPNTeam({
      teamId,
      teamName,
      teamLogo,
      sport,
      leagueSlug,
      guildId,
      notifyRoleId,
      channelId
    });

    await newTeam.save();
    
    // Return success response
    if (req.headers.accept?.includes('application/json')) {
      res.json({ success: true, team: newTeam });
    } else {
      res.redirect('/');
    }
  } catch (error: any) {
    console.error('Failed to add team:', error);
    
    // Check for duplicate key error
    if (error.code === 11000) {
      return res.status(409).json({ error: 'This team already exists for this server' });
    }
    
    res.status(500).json({ error: 'Failed to add team' });
  }
});

app.get('/api/teams', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const guildId = req.query.guildId as string;

    // Query parameters for filtering
    const query: any = {};
    if (guildId) {
      query.guildId = guildId;
    }

    // Use ESPN collection
    const teams = await ESPNTeam.find(query).sort({ updatedAt: -1 });
    res.json(teams);
  } catch (error) {
    console.error('Failed to get teams:', error);
    res.status(500).json({ error: 'Failed to get teams' });
  }
});

/**
 * Update the notify role or channel on a watched team.
 *
 * Previously the only way to repoint a team at a different role was to delete
 * it and add it again.
 */
app.patch('/api/teams/:teamId', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const teamId = req.params.teamId;
    const { guildId, sport, leagueSlug, notifyRoleId, channelId } = req.body;

    const updates: Record<string, string> = {};
    if (notifyRoleId) updates.notifyRoleId = notifyRoleId;
    if (channelId) updates.channelId = channelId;

    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

    const team = await ESPNTeam.findOneAndUpdate(
      { teamId, guildId, ...(sport ? { sport } : {}), ...(leagueSlug ? { leagueSlug } : {}) },
      { $set: updates },
      { new: true }
    );

    if (!team) {
      return res.status(404).json({ error: 'Team not found' });
    }

    return res.json({ success: true, team });
  } catch (error) {
    console.error('Failed to update team:', error);
    return res.status(500).json({ error: 'Failed to update team' });
  }
});

app.delete('/api/teams/:teamId', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const teamId = req.params.teamId;
    const guildId = req.query.guildId as string;
    const { sport, leagueSlug } = req.query as { sport?: string; leagueSlug?: string };

    // Team ids are only unique within a league - NBA 13 and NHL 13 are
    // different teams - so match the same key the unique index uses.
    const result = await ESPNTeam.deleteOne({
      teamId,
      guildId,
      ...(sport ? { sport } : {}),
      ...(leagueSlug ? { leagueSlug } : {})
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Team not found' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Failed to delete team:', error);
    res.status(500).json({ error: 'Failed to delete team' });
  }
});

// League-specific endpoints (using new ESPN collections)
app.post('/api/leagues', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const { leagueId, leagueName, leagueLogo, sport, notifyRoleId, channelId, excludedWords, guildId } = req.body;

    // Process excluded words
    let excludedWordsArray: string[] = [];
    if (Array.isArray(excludedWords)) {
      excludedWordsArray = excludedWords;
    } else if (typeof excludedWords === 'string') {
      excludedWordsArray = excludedWords.split(',').map((word: string) => word.trim()).filter(Boolean);
    }

    // Create new league in ESPN collection
    const newLeague = new ESPNLeague({
      leagueId,
      leagueName,
      leagueLogo,
      sport,
      guildId,
      notifyRoleId,
      channelId,
      excludedWords: excludedWordsArray
    });

    await newLeague.save();
    
    // Return success response
    if (req.headers.accept?.includes('application/json')) {
      res.json({ success: true, league: newLeague });
    } else {
      res.redirect('/');
    }
  } catch (error: any) {
    console.error('Failed to add league:', error);
    
    // Check for duplicate key error
    if (error.code === 11000) {
      return res.status(409).json({ error: 'This league already exists for this server' });
    }
    
    res.status(500).json({ error: 'Failed to add league' });
  }
});

app.get('/api/leagues', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const guildId = req.query.guildId as string;

    // Query parameters for filtering
    const query: any = {};
    if (guildId) {
      query.guildId = guildId;
    }

    // Use ESPN collection
    const leagues = await ESPNLeague.find(query).sort({ updatedAt: -1 });
    res.json(leagues);
  } catch (error) {
    console.error('Failed to get leagues:', error);
    res.status(500).json({ error: 'Failed to get leagues' });
  }
});

/**
 * Update the notify role, channel or excluded words on a watched league.
 */
app.patch('/api/leagues/:leagueId', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const leagueId = req.params.leagueId;
    const { guildId, sport, notifyRoleId, channelId, excludedWords } = req.body;

    const updates: Record<string, any> = {};
    if (notifyRoleId) updates.notifyRoleId = notifyRoleId;
    if (channelId) updates.channelId = channelId;
    if (excludedWords !== undefined) {
      updates.excludedWords = Array.isArray(excludedWords)
        ? excludedWords
        : String(excludedWords).split(',').map(word => word.trim()).filter(Boolean);
    }

    if (!Object.keys(updates).length) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

    const league = await ESPNLeague.findOneAndUpdate(
      { leagueId, guildId, ...(sport ? { sport } : {}) },
      { $set: updates },
      { new: true }
    );

    if (!league) {
      return res.status(404).json({ error: 'League not found' });
    }

    return res.json({ success: true, league });
  } catch (error) {
    console.error('Failed to update league:', error);
    return res.status(500).json({ error: 'Failed to update league' });
  }
});

app.delete('/api/leagues/:leagueId', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const leagueId = req.params.leagueId;
    const guildId = req.query.guildId as string;
    const { sport } = req.query as { sport?: string };

    // Delete league from ESPN collection
    const result = await ESPNLeague.deleteOne({
      leagueId,
      guildId,
      ...(sport ? { sport } : {})
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'League not found' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Failed to delete league:', error);
    res.status(500).json({ error: 'Failed to delete league' });
  }
});

// Discord data API endpoints
app.get('/api/discord/guilds', isAuthenticated, async (req, res) => {
  try {
    const user = req.user as any;
    const guilds = await getGuilds(user.accessToken);
    res.json(guilds);
    return;
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch guilds' });
    return;
  }
});

app.get('/api/discord/guilds/:guildId', isAuthenticated, async (req, res) => {
  try {
    const guildId = req.params.guildId;
    const guildData = await getGuildData(guildId);
    res.json(guildData);
    return;
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch guild data' });
    return;
  }
});

/**
 * Create a Discord role in a guild.
 *
 * Saves a trip to Discord's settings when adding a team: the bot creates the
 * role and the caller can immediately point notifications at it. Requires the
 * bot to have Manage Roles, and its own role must outrank the new one.
 */
app.post('/api/discord/guilds/:guildId/roles', isAuthenticatedApi, requiresGuildAccess, async (req, res) => {
  try {
    const guildId = req.params.guildId;
    const { name, color, mentionable } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'A role name is required' });
    }

    if (!process.env.DISCORD_TOKEN || !discordClient.isReady()) {
      return res.status(503).json({ error: 'Discord bot is not connected' });
    }

    const guild = await discordClient.guilds.fetch(guildId);
    const role = await guild.roles.create({
      name: String(name).trim().slice(0, 100),
      color: (color || '#99aab5') as ColorResolvable,
      // Notifications mention the role, so it has to be mentionable.
      mentionable: mentionable !== false,
      reason: 'Created from Discord Sport Notifier'
    });

    return res.json({ success: true, role: { id: role.id, name: role.name, color: role.hexColor } });
  } catch (error: any) {
    console.error('Failed to create role:', error);

    if (error.code === 50013) {
      return res.status(403).json({
        error: 'The bot lacks the Manage Roles permission, or its own role is not high enough in the list.'
      });
    }
    if (error.code === 30005) {
      return res.status(400).json({ error: 'This server has reached the maximum number of roles.' });
    }

    return res.status(500).json({ error: error.message || 'Failed to create role' });
  }
});

// ESPN API Endpoints

// Get list of available sports
app.get('/api/espn/sports', isAuthenticated, async (req, res) => {
  try {
    const sports = getSports();
    res.json(sports);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get sports' });
  }
});

// Get leagues for a sport
app.get('/api/espn/leagues/:sport', isAuthenticated, async (req, res) => {
  try {
    const sport = req.params.sport;
    const leagues = getLeagues(sport);
    res.json(leagues);
  } catch (error) {
    res.status(500).json({ error: 'Failed to get leagues' });
  }
});

// Get all teams for a sport/league
app.get('/api/espn/teams/:sport/:league', isAuthenticated, async (req, res) => {
  try {
    const { sport, league } = req.params;
    const query = req.query.q as string;

    let teams;
    if (query) {
      teams = await searchTeams(sport, league, query);
    } else {
      teams = await getTeams(sport, league);
    }

    // Transform to consistent format
    const transformedTeams = teams.map(team => ({
      id: team.id,
      name: team.displayName,
      shortName: team.abbreviation || team.shortDisplayName,
      logo: team.logo || (team.logos && team.logos[0]?.href),
      location: team.location,
      color: team.color
    }));

    res.json(transformedTeams);
  } catch (error) {
    console.error('Error fetching teams:', error);
    res.status(500).json({ error: 'Failed to get teams' });
  }
});

// Legacy endpoint - redirect to new ESPN endpoints
app.get('/api/sportsdb/search/teams', isAuthenticated, async (req, res) => {
  res.status(410).json({
    error: 'This endpoint is deprecated. Use /api/espn/teams/:sport/:league instead.',
    message: 'The application now uses ESPN API. Select a sport and league first.'
  });
});

app.get('/api/sportsdb/search/leagues', isAuthenticated, async (req, res) => {
  res.status(410).json({
    error: 'This endpoint is deprecated. Use /api/espn/sports and /api/espn/leagues/:sport instead.',
    message: 'The application now uses ESPN API.'
  });
});

// Start the server
app.listen(PORT, () => {
  console.log(`Server is running on http://localhost:${PORT}`);
});