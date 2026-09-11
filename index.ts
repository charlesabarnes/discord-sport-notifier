import { Client, GatewayIntentBits, TextChannel } from 'discord.js';
import * as dotenv from 'dotenv';
import { MongoClient, Db, Collection } from 'mongodb';
import { connectToDatabase, getConfigFromMongoDB, Config } from './src/models/db';
import { getUpcomingEvents, getUpcomingTeamEvents, ScheduledSession, SessionType } from './src/libs/espn';

dotenv.config();

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] });
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const MONGODB_URI = process.env.MONGODB_URI; // Your MongoDB connection string
const DB_NAME = process.env.DB_NAME || 'sportsdb';
const COLLECTION_NAME = process.env.ESPN_COLLECTION_NAME || 'espngames'; // New collection for ESPN data

/** How often to re-read config and re-fetch schedules from ESPN. */
const SCHEDULE_REFRESH_MS = 60 * 60 * 1000; // hourly
/** How often to look for games that are about to start. */
const NOTIFICATION_CHECK_MS = 60 * 1000;
/** A game is "starting" if it falls within this window either side of now. */
const NOTIFY_WINDOW_MS = 10 * 60 * 1000;
/** Finished games are dropped once they are this far in the past. */
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type Game = {
  eventId: string;
  eventName: string;
  eventDate: Date;
  notified: boolean;
  teamId?: string;
  notifyRoleId: string;
  channelId: string;
  /** Present only on rows written by session-aware code; see migrateLegacyRows. */
  sessionType?: SessionType;
  sessionLabel?: string;
};

// Initialize config
let config: Config = { teams: [], leagues: [] };

let db: Db;
let gamesCollection: Collection<Game>;

const mongoClient = new MongoClient(MONGODB_URI!);

async function connectToMongoDBForGames() {
  await mongoClient.connect();
  db = mongoClient.db(DB_NAME);
  gamesCollection = db.collection(COLLECTION_NAME);
  console.log('Connected to MongoDB for games collection');

  // checkDatabaseForNotifications runs every minute against this collection.
  await gamesCollection.createIndex({ eventId: 1 }, { unique: true });
  await gamesCollection.createIndex({ eventDate: 1, notified: 1 });
}

/**
 * Drop rows written before the bot understood sessions.
 *
 * Those rows scheduled a racing weekend off the *event* date, which ESPN sets
 * to the first practice session - so an F1 row would fire on Friday morning
 * under the Grand Prix name. Anything already in the notification window is
 * left alone so a restart cannot double-notify.
 */
async function migrateLegacyRows() {
  const safelyInTheFuture = new Date(Date.now() + 60 * 60 * 1000);

  const result = await gamesCollection.deleteMany({
    sessionType: { $exists: false },
    eventDate: { $gt: safelyInTheFuture }
  });

  if (result.deletedCount) {
    console.log(`Removed ${result.deletedCount} pre-session schedule rows; they will be re-fetched`);
  }
}

/** Keep the collection from growing without bound. */
async function pruneFinishedGames() {
  const cutoff = new Date(Date.now() - RETENTION_MS);
  const result = await gamesCollection.deleteMany({ eventDate: { $lt: cutoff } });

  if (result.deletedCount) {
    console.log(`Pruned ${result.deletedCount} games older than ${RETENTION_MS / 86400000} days`);
  }
}

client.once('ready', async () => {
  console.log(`Logged in as ${client.user?.tag}!`);

  // Connect to MongoDB for our games collection
  await connectToMongoDBForGames();

  // Connect to Mongoose for config
  await connectToDatabase();

  await migrateLegacyRows();

  // Get the configuration from MongoDB
  config = await getConfigFromMongoDB();
  console.log(`Loaded config from MongoDB: ${config.teams.length} teams, ${config.leagues.length} leagues`);

  console.log('Initializing event scheduling...');
  checkUpcomingGames().catch(err => console.error('Initial checkUpcomingGames failed:', err));
  setInterval(() => {
    checkUpcomingGames().catch(err => console.error('Scheduled checkUpcomingGames failed:', err));
  }, SCHEDULE_REFRESH_MS);
  console.log(`Refreshing schedules every ${SCHEDULE_REFRESH_MS / 60000} minutes`);

  console.log('Starting notification check interval (every 60 seconds)');
  setInterval(checkDatabaseForNotifications, NOTIFICATION_CHECK_MS);
});

async function checkUpcomingGames() {
  try {
    console.log(`Starting checkUpcomingGames at ${new Date().toISOString()}`);

    // Refresh config from database so UI changes take effect without a restart
    config = await getConfigFromMongoDB();
    console.log(`Refreshed config: ${config?.teams?.length || 0} teams and ${config?.leagues?.length || 0} leagues`);

    const teamPromises = (config?.teams || []).map(async (team) => {
      await fetchUpcomingGames(team.teamId, team.sport, team.leagueSlug, team.notifyRoleId, team.channelId);
    });

    const leaguePromises = (config?.leagues || []).map(async (league) => {
      await fetchUpcomingLeagueEvents(league.leagueId, league.sport, league.notifyRoleId, league.channelId, league.excludedWords);
    });

    await Promise.all([...teamPromises, ...leaguePromises]);
    await pruneFinishedGames();
    console.log('Completed checkUpcomingGames successfully');
  } catch (error) {
    console.error('Error in checkUpcomingGames:', error);
  }
}

/** Upsert a session, leaving any existing `notified` flag untouched. */
async function storeSession(session: ScheduledSession, notifyRoleId: string, channelId: string, teamId?: string) {
  const gameDate = new Date(session.date);

  console.log(`Event: ${session.name}, Date: ${session.date}, Parsed date: ${gameDate}`);

  await gamesCollection.updateOne(
    { eventId: session.id },
    {
      $set: {
        eventId: session.id,
        eventName: session.name,
        eventDate: gameDate,
        notifyRoleId,
        channelId,
        sessionType: session.sessionType,
        ...(session.sessionLabel ? { sessionLabel: session.sessionLabel } : {}),
        ...(teamId ? { teamId } : {})
      }
    },
    { upsert: true }
  );
}

async function fetchUpcomingLeagueEvents(leagueId: string, sport: string, notifyRoleId: string, leagueChannelId: string, excludedWords?: string[]) {
  try {
    console.log(`Fetching events for league ${leagueId} (${sport})`);

    const sessions = await getUpcomingEvents(sport, leagueId);

    if (!sessions.length) {
      console.log(`No upcoming events found for league ${leagueId}`);
      return;
    }

    for (const session of sessions) {
      if (excludedWords?.length) {
        const excluded = excludedWords.some(word =>
          session.name.toLowerCase().includes(word.toLowerCase())
        );
        if (excluded) {
          console.log(`Excluded event: ${session.name}`);
          continue;
        }
      }

      await storeSession(session, notifyRoleId, leagueChannelId);
    }

    console.log(`Fetched and stored ${sessions.length} events for league ${leagueId}`);
  } catch (error) {
    console.error(`Error fetching upcoming league events for league ${leagueId}:`, error);
  }
}

async function fetchUpcomingGames(teamId: string, sport: string, leagueSlug: string, notifyRoleId: string, leagueChannelId: string) {
  try {
    console.log(`Fetching games for team ${teamId} (${sport}/${leagueSlug})`);

    const sessions = await getUpcomingTeamEvents(sport, leagueSlug, teamId);

    if (!sessions.length) {
      console.log(`No upcoming games found for team ${teamId}`);
      return;
    }

    for (const session of sessions) {
      await storeSession(session, notifyRoleId, leagueChannelId, teamId);
    }

    console.log(`Fetched and stored ${sessions.length} games for team ${teamId}`);
  } catch (error) {
    console.error(`Error fetching upcoming games for team ${teamId}:`, error);
  }
}

async function checkDatabaseForNotifications() {
  const now = Date.now();

  try {
    const games = await gamesCollection.find({
      eventDate: { $gte: new Date(now - NOTIFY_WINDOW_MS), $lte: new Date(now + NOTIFY_WINDOW_MS) },
      $or: [
        { notified: { $exists: false } },
        { notified: false }
      ]
    }).toArray();

    for (const game of games) {
      // fetch() falls back to the API when the channel is not in the gateway
      // cache; cache.get() would silently drop the notification.
      const channel = await client.channels.fetch(game.channelId).catch(error => {
        console.error(`Could not fetch channel ${game.channelId} for ${game.eventName}:`, error.message);
        return null;
      });

      if (!channel?.isTextBased()) {
        console.error(`Channel ${game.channelId} is unavailable or not a text channel; skipping ${game.eventName}`);
        continue;
      }

      const eventDateUnix = Math.floor(game.eventDate.getTime() / 1000);
      await (channel as TextChannel).send(
        `<@&${game.notifyRoleId}> A game is coming up: ${game.eventName} at <t:${eventDateUnix}:R>`
      );
      await gamesCollection.updateOne(
        { eventId: game.eventId },
        { $set: { notified: true } }
      );
    }
  } catch (error) {
    console.error('Error checking database for notifications:', error);
  }
}

client.login(DISCORD_TOKEN);
