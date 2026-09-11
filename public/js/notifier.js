/* Alpine component backing the configuration screen. */

const INPUT_CLASS =
  'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition ' +
  'focus:border-blurple focus:ring-2 focus:ring-blurple/20 disabled:cursor-not-allowed disabled:opacity-50 ' +
  'dark:border-ink-500 dark:bg-ink-700';

const LABEL_CLASS = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';

/** fetch + JSON, surfacing the server's error message rather than a status code. */
async function apiFetch(url, options = {}) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    ...options
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch (e) {
    /* empty or non-JSON body */
  }

  if (!response.ok) {
    throw new Error(payload?.error || `Request failed (${response.status})`);
  }

  return payload;
}

function notifierApp() {
  return {
    guilds: [],
    selectedGuildId: null,
    guildData: { channels: [], roles: [], botPermissions: {} },
    guildError: '',
    activeTab: 'teams',

    teams: [],
    leagues: [],
    loadingWatchlist: false,
    saving: false,

    // ESPN pickers - teams tab
    espnSports: [],
    espnLeagues: [],
    espnTeams: [],
    selectedSport: '',
    selectedLeagueSlug: '',
    selectedTeam: null,
    teamFilter: '',
    loadingTeams: false,
    formChannelId: '',
    formRoleId: '',

    // ESPN pickers - leagues tab
    espnLeaguesForLeagueTab: [],
    selectedLeagueSport: '',
    selectedLeagueForAdd: '',
    leagueChannelId: '',
    leagueRoleId: '',
    leagueExcludedWords: '',

    // Inline editing
    editKey: null,
    editRoleId: '',
    editChannelId: '',
    editExcludedWords: '',

    roleCreator: { open: false, name: '', color: '#5865f2', saving: false, target: 'team' },

    /** ESPN team lists are static per league; fetching them once keeps the picker instant. */
    _teamCache: new Map(),

    get selectClass() { return INPUT_CLASS; },
    get labelClass() { return LABEL_CLASS; },

    get filteredTeams() {
      const query = this.teamFilter.trim().toLowerCase();
      if (!query) return this.espnTeams;

      return this.espnTeams.filter(team =>
        (team.name || '').toLowerCase().includes(query) ||
        (team.shortName || '').toLowerCase().includes(query) ||
        (team.location || '').toLowerCase().includes(query)
      );
    },

    get canAddTeam() {
      return Boolean(this.selectedTeam && this.selectedSport && this.selectedLeagueSlug &&
        this.formChannelId && this.formRoleId && this.selectedGuildId);
    },

    get canAddLeague() {
      return Boolean(this.selectedLeagueForAdd && this.selectedLeagueSport &&
        this.leagueChannelId && this.leagueRoleId && this.selectedGuildId);
    },

    async init() {
      const seed = document.getElementById('bootstrap-guilds');
      try {
        this.guilds = JSON.parse(seed?.textContent || '[]') || [];
      } catch (e) {
        this.guilds = [];
      }

      try {
        this.espnSports = await apiFetch('/api/espn/sports');
      } catch (error) {
        showNotification(error.message, 'error');
      }

      // One server is the common case - open it without a second click.
      if (this.guilds.length === 1) {
        this.selectGuild(this.guilds[0].id);
      }
    },

    // ── Lookups ──────────────────────────────────────────────────────
    roleName(roleId) {
      return this.guildData.roles.find(r => r.id === roleId)?.name || `Unknown role (${roleId})`;
    },

    roleStyle(roleId) {
      const role = this.guildData.roles.find(r => r.id === roleId);
      if (!role || role.color === '#000000') {
        return 'background-color:#64748b33;color:inherit';
      }
      return `background-color:${role.color};color:${contrastColor(role.color)}`;
    },

    channelName(channelId) {
      return this.guildData.channels.find(c => c.id === channelId)?.name || channelId;
    },

    rowKey(item) {
      return item.teamId
        ? `t:${item.teamId}:${item.sport}:${item.leagueSlug}`
        : `l:${item.leagueId}:${item.sport}`;
    },

    // ── Guild selection ──────────────────────────────────────────────
    async selectGuild(guildId) {
      this.selectedGuildId = guildId;
      this.guildError = '';
      this.cancelEdit();
      this.loadingWatchlist = true;

      try {
        // Guild metadata and the watchlist are independent - fetch together.
        const [guildData, teams, leagues] = await Promise.all([
          apiFetch(`/api/discord/guilds/${guildId}`),
          apiFetch(`/api/teams?guildId=${guildId}`),
          apiFetch(`/api/leagues?guildId=${guildId}`)
        ]);

        this.guildData = { channels: [], roles: [], botPermissions: {}, ...guildData };
        this.guildError = guildData.error || '';
        this.teams = teams || [];
        this.leagues = leagues || [];
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.loadingWatchlist = false;
      }
    },

    async loadWatchlist() {
      if (!this.selectedGuildId) return;
      this.loadingWatchlist = true;

      try {
        const [teams, leagues] = await Promise.all([
          apiFetch(`/api/teams?guildId=${this.selectedGuildId}`),
          apiFetch(`/api/leagues?guildId=${this.selectedGuildId}`)
        ]);
        this.teams = teams || [];
        this.leagues = leagues || [];
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.loadingWatchlist = false;
      }
    },

    // ── ESPN pickers ─────────────────────────────────────────────────
    async onSportChange() {
      this.selectedLeagueSlug = '';
      this.espnLeagues = [];
      this.espnTeams = [];
      this.selectedTeam = null;
      this.teamFilter = '';

      if (!this.selectedSport) return;

      try {
        this.espnLeagues = await apiFetch(`/api/espn/leagues/${this.selectedSport}`);
      } catch (error) {
        showNotification(error.message, 'error');
      }
    },

    async onLeagueChange() {
      this.espnTeams = [];
      this.selectedTeam = null;
      this.teamFilter = '';

      if (!this.selectedSport || !this.selectedLeagueSlug) return;

      const cacheKey = `${this.selectedSport}/${this.selectedLeagueSlug}`;
      if (this._teamCache.has(cacheKey)) {
        this.espnTeams = this._teamCache.get(cacheKey);
        return;
      }

      this.loadingTeams = true;
      try {
        const teams = await apiFetch(`/api/espn/teams/${cacheKey}`);
        this._teamCache.set(cacheKey, teams);
        this.espnTeams = teams;
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.loadingTeams = false;
      }
    },

    async onLeagueSportChange() {
      this.espnLeaguesForLeagueTab = [];
      this.selectedLeagueForAdd = '';

      if (!this.selectedLeagueSport) return;

      try {
        this.espnLeaguesForLeagueTab = await apiFetch(`/api/espn/leagues/${this.selectedLeagueSport}`);
      } catch (error) {
        showNotification(error.message, 'error');
      }
    },

    // ── Create ───────────────────────────────────────────────────────
    async addTeam() {
      if (!this.canAddTeam) return;
      this.saving = true;

      try {
        await apiFetch('/api/teams', {
          method: 'POST',
          body: JSON.stringify({
            teamId: this.selectedTeam.id,
            teamName: this.selectedTeam.name,
            teamLogo: this.selectedTeam.logo,
            sport: this.selectedSport,
            leagueSlug: this.selectedLeagueSlug,
            guildId: this.selectedGuildId,
            channelId: this.formChannelId,
            notifyRoleId: this.formRoleId
          })
        });

        showNotification(`Now watching ${this.selectedTeam.name}`);
        this.selectedTeam = null;
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.saving = false;
      }
    },

    async addLeague() {
      if (!this.canAddLeague) return;
      this.saving = true;

      const league = this.espnLeaguesForLeagueTab.find(l => l.slug === this.selectedLeagueForAdd);

      try {
        await apiFetch('/api/leagues', {
          method: 'POST',
          body: JSON.stringify({
            leagueId: this.selectedLeagueForAdd,
            leagueName: league?.name || this.selectedLeagueForAdd,
            leagueLogo: '',
            sport: this.selectedLeagueSport,
            guildId: this.selectedGuildId,
            channelId: this.leagueChannelId,
            notifyRoleId: this.leagueRoleId,
            excludedWords: this.leagueExcludedWords
          })
        });

        showNotification(`Now watching ${league?.name || this.selectedLeagueForAdd}`);
        this.selectedLeagueForAdd = '';
        this.leagueExcludedWords = '';
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.saving = false;
      }
    },

    // ── Edit ─────────────────────────────────────────────────────────
    startEdit(item) {
      this.editKey = this.rowKey(item);
      this.editRoleId = item.notifyRoleId;
      this.editChannelId = item.channelId;
      this.editExcludedWords = (item.excludedWords || []).join(', ');
    },

    cancelEdit() {
      this.editKey = null;
      this.editRoleId = '';
      this.editChannelId = '';
      this.editExcludedWords = '';
    },

    async saveTeamEdit(team) {
      this.saving = true;

      try {
        await apiFetch(`/api/teams/${team.teamId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            guildId: this.selectedGuildId,
            sport: team.sport,
            leagueSlug: team.leagueSlug,
            notifyRoleId: this.editRoleId,
            channelId: this.editChannelId
          })
        });

        showNotification(`Updated ${team.teamName}`);
        this.cancelEdit();
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.saving = false;
      }
    },

    async saveLeagueEdit(league) {
      this.saving = true;

      try {
        await apiFetch(`/api/leagues/${league.leagueId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            guildId: this.selectedGuildId,
            sport: league.sport,
            notifyRoleId: this.editRoleId,
            channelId: this.editChannelId,
            excludedWords: this.editExcludedWords
          })
        });

        showNotification(`Updated ${league.leagueName}`);
        this.cancelEdit();
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.saving = false;
      }
    },

    // ── Delete ───────────────────────────────────────────────────────
    async removeTeam(team) {
      if (!confirm(`Stop watching ${team.teamName}?`)) return;

      const params = new URLSearchParams({
        guildId: this.selectedGuildId,
        sport: team.sport,
        leagueSlug: team.leagueSlug
      });

      try {
        await apiFetch(`/api/teams/${team.teamId}?${params}`, { method: 'DELETE' });
        showNotification(`Removed ${team.teamName}`);
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      }
    },

    async removeLeague(league) {
      if (!confirm(`Stop watching ${league.leagueName}?`)) return;

      const params = new URLSearchParams({ guildId: this.selectedGuildId, sport: league.sport });

      try {
        await apiFetch(`/api/leagues/${league.leagueId}?${params}`, { method: 'DELETE' });
        showNotification(`Removed ${league.leagueName}`);
        await this.loadWatchlist();
      } catch (error) {
        showNotification(error.message, 'error');
      }
    },

    // ── Role creation ────────────────────────────────────────────────
    openRoleCreator() {
      this.roleCreator.target = this.activeTab === 'leagues' ? 'league' : 'team';
      this.roleCreator.name = this.roleCreator.target === 'team' && this.selectedTeam
        ? this.selectedTeam.name
        : '';
      this.roleCreator.color = '#5865f2';
      this.roleCreator.open = true;
    },

    async createRole() {
      const name = this.roleCreator.name.trim();
      if (!name || !this.guildData.botPermissions?.canManageRoles) return;

      this.roleCreator.saving = true;

      try {
        const result = await apiFetch(`/api/discord/guilds/${this.selectedGuildId}/roles`, {
          method: 'POST',
          body: JSON.stringify({ name, color: this.roleCreator.color, mentionable: true })
        });

        // Show it immediately rather than re-fetching the whole guild.
        this.guildData.roles = [
          { ...result.role, mentionable: true, editable: true },
          ...this.guildData.roles
        ];

        if (this.roleCreator.target === 'league') {
          this.leagueRoleId = result.role.id;
        } else {
          this.formRoleId = result.role.id;
        }

        showNotification(`Created @${result.role.name}`);
        this.roleCreator.open = false;
      } catch (error) {
        showNotification(error.message, 'error');
      } finally {
        this.roleCreator.saving = false;
      }
    }
  };
}
