# Discord Sport Notifier

This project is a Discord bot that notifies specific roles when a sports game is coming up. The bot fetches upcoming game data from the Sports DB API and sends notifications to designated channels in your Discord server.

## Features

- Fetches upcoming games for specified teams from the Sports DB API.
- Stores game information in a MongoDB database.
- Sends notifications to specific Discord channels and roles about upcoming games.
- Checks for new games daily and for notifications every minute.
- Configuration UI for easy management of teams and leagues by environment.

## Prerequisites

- Node.js
- Docker (for containerization)
- MongoDB
- A Discord bot token
- An API key for The Sports DB API

## Getting Started

### Installation

1. **Clone the repository:**
   ```sh
   git clone https://github.com/your-username/discord-sport-notifier.git
   cd discord-sport-notifier
   npm install
   ```
2. **Set your environment variables:**
    ```
    # Bot Authentication
    DISCORD_TOKEN=your-discord-bot-token
    
    # Database Configuration
    MONGODB_URI=your-mongodb-connection-string
    DB_NAME=sportsdb
    COLLECTION_NAME=games
    
    # UI Configuration
    UI_PORT=3000 # Optional, defaults to 3000
    
    # Discord OAuth Integration (OPTIONAL - for enhanced UI with Discord integration)
    DISCORD_CLIENT_ID=your-discord-application-client-id
    DISCORD_CLIENT_SECRET=your-discord-application-client-secret
    DISCORD_CALLBACK_URL=http://localhost:3000/auth/discord/callback
    SESSION_SECRET=a-long-random-string # generate with: openssl rand -hex 32
    ```

3. **Setting up Discord OAuth (OPTIONAL)**
   
   The UI works in two modes:
   - **Basic Mode**: Manual configuration without Discord integration (default)
   - **Enhanced Mode**: Discord OAuth integration for server/role/channel selection

   To enable the enhanced mode with Discord OAuth integration:
   
   1. Go to [Discord Developer Portal](https://discord.com/developers/applications)
   2. Click on "New Application" and name it (e.g., "Sports Notifier")
   3. Navigate to the "OAuth2" section
   4. Add a redirect URL: `http://localhost:3000/auth/discord/callback` (or your custom domain)
   5. Copy the Client ID and Client Secret to your environment variables
   6. Under "Bot" section, enable the following Privileged Gateway Intents:
      - Server Members Intent
      - Message Content Intent
   7. Add the bot to your Discord server with the following permissions:
      - Read Messages/View Channels
      - Send Messages
      - Manage Roles (if you want to automatically create roles)
   
   You can use this URL template to add the bot to your server:
   `https://discord.com/api/oauth2/authorize?client_id=YOUR_CLIENT_ID&permissions=268435456&scope=bot`
   
   > **Note**: If you don't set up Discord OAuth, the UI will still work in basic mode, allowing you to configure notifications manually.
3. **Build the application**
   ```sh
   npm run build
   ```

4. **Run the bot and configuration UI**
   ```sh
   npm run start:all
   ```

## Configuration UI

The project includes a web-based configuration UI that allows you to manage your team and league notifications. You can access it at `http://localhost:3000` (or your custom port if specified).

### UI Modes

The UI operates in two modes:

1. **Basic Mode** (default): Manual configuration without Discord integration
   - Read-only: shows the current configuration but cannot edit it
   - No login required

2. **Enhanced Mode**: With Discord OAuth integration
   - Login with Discord to select servers, roles, and channels
   - Search for teams and leagues with auto-complete
   - Visual selection of teams and leagues with logos/badges
   - Requires setting up Discord OAuth credentials

> Note: The UI automatically detects if Discord OAuth credentials are available and switches to the appropriate mode.

### Features

The UI allows you to:

- Configure teams and leagues for notifications
- Add and remove teams to track for notifications
- Add and remove leagues to track for notifications
- Configure channel IDs and role IDs for notifications
- Set excluded words for league events

### Running Just the UI

If you want to run only the configuration UI:

```sh
npm run start:ui
```

### Running Just the Bot

If you want to run only the Discord bot:

```sh
npm run start
```


## Docker Support

The application can be run using Docker:

```sh
# Using docker-compose
docker-compose up -d

# Or using Docker directly
docker run -d \
  -e DISCORD_TOKEN=your_token \
  -e MONGODB_URI=your_mongodb_uri \
  -p 3000:3000 \
  ghcr.io/charlesabarnes/discord-sport-notifier:latest
```

### Pre-built Docker Images

Pre-built Docker images are available on GitHub Container Registry:

```
ghcr.io/charlesabarnes/discord-sport-notifier:latest
```

## Notifications

The bot checks each watched team and league hourly and announces a game ten
minutes before it starts.

### Racing (F1, NASCAR, IndyCar)

A race weekend is a single ESPN event containing several sessions - practice,
qualifying and the race. The bot flattens those into individual sessions and
**only announces the race**; practice and qualifying are skipped. To change
that, edit `NOTIFIED_SESSION_TYPES` in `src/libs/espn/index.ts`.

## Bot permissions

In the server you are configuring, the bot needs:

| Permission | Needed for |
| --- | --- |
| View Channel / Send Messages | Posting notifications |
| Mention @everyone, @here, and All Roles | Pinging a role that is not itself marked mentionable |
| Manage Roles | Creating roles from the UI (optional) |

For role creation, the bot's own role must also sit **above** the roles it
creates in Server Settings -> Roles.

## Screenshot

![Discord Sport Notifier Screenshot](discord_sports_notifier.jpg)

## Setting up in Unraid

1. Add the Docker image from GitHub Packages:
   - Repository: `ghcr.io/charlesabarnes/discord-sport-notifier`
   - Tag: `latest`

2. Set the required environment variables in the Unraid Docker template:
   - DISCORD_TOKEN
   - MONGODB_URI
   - BASE_URL (your external URL, e.g., "http://unraid.local:3000" or "https://sports.example.com")
   
   For Discord OAuth (optional):
   - DISCORD_CLIENT_ID
   - DISCORD_CLIENT_SECRET
   - DISCORD_CALLBACK_URL (should be BASE_URL + "/auth/discord/callback")

3. Map port 3000 to access the web UI

4. Set container to auto-start and restart policy to "unless-stopped"