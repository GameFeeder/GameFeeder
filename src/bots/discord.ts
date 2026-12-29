import {
  ActivityType,
  type APIEmbed,
  BaseGuildTextChannel,
  Client,
  DiscordAPIError,
  type Channel as DiscordChannel,
  DMChannel,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  type HexColorString,
  type MessageCreateOptions,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  PermissionsBitField,
  type PresenceData,
  RESTJSONErrorCodes,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import Channel from '../channel.js';
import Command from '../commands/command.js';
import CommandGroup from '../commands/command_group.js';
import Game from '../game.js';
import ConfigManager from '../managers/config_manager.js';
import ProjectManager from '../managers/project_manager.js';
import type { RootNode } from '../markup/ast.js';
import { doc, paragraph, text } from '../markup/build.js';
import { sanitizeUrl } from '../markup/escape.js';
import { fitDocument } from '../markup/limit.js';
import {
  DISCORD_EMBED_AUTHOR,
  DISCORD_EMBED_DESCRIPTION,
  DISCORD_EMBED_FOOTER,
  DISCORD_EMBED_TITLE,
  DISCORD_EMBED_TOTAL,
  DISCORD_MESSAGE,
} from '../markup/limits.js';
import extractCoverImage from '../markup/media.js';
import renderDiscord from '../markup/renderers/discord.js';
import Message from '../message.js';
import Notification from '../notifications/notification.js';
import Permissions from '../permissions.js';
import User, { UserRole } from '../user.js';
import { mapAsync } from '../util/array_util.js';
import rollbar_client from '../util/rollbar_client.js';
import { assertIsDefined, StrUtil, toKebabCase } from '../util/util.js';
import type { BotMessage } from './bot.js';
import { BotClient } from './bot.js';

export default class DiscordBot extends BotClient {
  private static standardBot: DiscordBot;
  private bot: Client;
  /** The slash commands registered with Discord, keyed by their (kebab-case) name. */
  private commandByName: Map<string, Command> = new Map();
  /** The slash command definitions to register with the Discord API on startup. */
  private slashCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [];

  constructor(
    private token: string,
    autostart: boolean,
  ) {
    // Discord only uses slash commands, which are always triggered with '/'; unlike
    // Telegram, its prefix isn't configurable.
    super('discord', 'Discord', '/', autostart);

    // Set up the bot
    this.bot = new Client({
      intents: [
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
      ],
      // Without this, DM interactions resolve to an uncached channel (the client only
      // caches a channel from interaction data when its partial is enabled), which makes
      // permission checks fail closed and wrongly wipes the channel's subscription data.
      partials: [Partials.Channel],
    });
  }

  /** Converts a command's internal camelCase name to a Discord-legal, lowercase, kebab-case
   * slash command name (e.g. 'notifyGameSubs' -> 'notify-game-subs').
   *
   * @param name - The internal command name.
   */
  public static toSlashCommandName(name: string): string {
    return toKebabCase(name);
  }

  /** Converts a Discord slash command's (trimmed) 'args' string option into the
   * CommandGroup 'group' text its regex-based argument parsing expects. That parsing
   * requires a leading whitespace character (e.g. subscribe's action trigger is
   * /^\s+.../), which Discord's trimmed string option never includes on its own.
   *
   * @param argsString - The raw value of the 'args' string option.
   */
  public static toCommandGroupArgs(argsString: string): string {
    return argsString ? ` ${argsString}` : '';
  }

  public static getBot(): DiscordBot {
    if (this.standardBot) {
      return this.standardBot;
    }
    // Discord Bot
    const { token: discordToken, enabled: discordAutostart } = ConfigManager.getBotConfig().discord;

    this.standardBot = new DiscordBot(discordToken, discordAutostart);
    return this.standardBot;
  }

  public getUserName(): string {
    if (!this.enabled || !this.userName) {
      return 'Discord bot user name not set';
    }
    return this.userName;
  }

  public getUserTag(): string {
    if (!this.enabled || !this.userTag) {
      return 'Discord bot user tag not set';
    }
    return this.userTag;
  }

  public getUser(): User {
    const userID = this.bot.user?.id;

    if (!userID) {
      throw new Error('Discord bot user not found.');
    }

    return new User(this, userID);
  }

  // eslint-disable-next-line require-await
  public async getChannelUserCount(channel: Channel): Promise<number> {
    const discordChannel = this.bot.channels.cache.get(channel.id);

    if (discordChannel instanceof DMChannel) {
      return 1;
    }
    if (discordChannel instanceof TextChannel) {
      return discordChannel.guild.memberCount - 1;
    }
    // Group DMs seem to be deprecated
    return 0;
  }

  public getChannelCount(game?: Game): number {
    let channels = this.getBotChannels();
    // Save guilds
    const seenGuilds = new Map<string, boolean>();
    // Only consider each guild once
    channels = channels.filter((channel) => {
      if (game && !channel.gameSubs.includes(game)) {
        return false;
      }

      const discordChannel = this.bot.channels.cache.get(channel.id);

      if (discordChannel instanceof TextChannel) {
        const guildID = discordChannel.guild.id;
        const isDuplicate = seenGuilds.get(guildID);
        seenGuilds.set(guildID, true);
        return !isDuplicate;
      }

      return true;
    });

    return channels.length;
  }

  public async getUserCount(game?: Game): Promise<number> {
    let channels = this.getBotChannels();
    // Save guilds
    const seenGuilds = new Map<string, boolean>();
    // Only consider each guild once
    channels = channels.filter((channel) => {
      if (game && !channel.gameSubs.includes(game)) {
        return false;
      }

      const discordChannel = this.bot.channels.cache.get(channel.id);

      if (discordChannel instanceof TextChannel) {
        const guildID = discordChannel.guild.id;
        const isDuplicate = seenGuilds.get(guildID);
        seenGuilds.set(guildID, true);
        return !isDuplicate;
      }

      return true;
    });

    // Aggregate results
    const userCounts = await mapAsync(channels, (botChannel) => botChannel.getUserCount());
    const userCount = userCounts.reduce((prevValue, curValue) => prevValue + curValue, 0);
    return userCount;
  }

  public async getUserRole(user: User, channel: Channel): Promise<UserRole> {
    // Check if the user is one of the owners
    const ownerIds = (await this.getOwners()).map((owner) => owner.id);
    if (ownerIds.includes(user.id)) {
      return UserRole.OWNER;
    }

    const discordChannel = this.bot.channels.cache.get(channel.id);
    // Check if the user has default admin rights
    if (discordChannel instanceof DMChannel) {
      return UserRole.ADMIN;
    }
    // Covers both TextChannel and NewsChannel (announcement channels)
    if (discordChannel instanceof BaseGuildTextChannel) {
      // Check if the user is an admin on this channel
      const discordUser = discordChannel.members.get(user.id);
      if (discordUser?.permissions.has(PermissionsBitField.Flags.Administrator)) {
        return UserRole.ADMIN;
      }
    }
    // The user is just a regular user
    return UserRole.USER;
  }

  /** Gets the Discord channel with the given ID.
   *
   * The cache is not complete: it holds no DM channels after a restart, for example. So a
   * channel missing from it says nothing about our access, and Discord has to be asked.
   *
   * @param id - The ID of the channel.
   * @returns The channel, or undefined if Discord confirmed that the bot has no access to it.
   * @throws If the channel could not be looked up, e.g. because the Discord API is down.
   */
  private async fetchDiscordChannel(id: string): Promise<DiscordChannel | undefined> {
    const cachedChannel = this.bot.channels.cache.get(id);
    if (cachedChannel) {
      return cachedChannel;
    }

    try {
      const discordChannel = await this.bot.channels.fetch(id);
      if (!discordChannel) {
        throw new Error(`Discord channel ${id} could not be resolved.`);
      }
      return discordChannel;
    } catch (error) {
      if (
        error instanceof DiscordAPIError &&
        (error.code === RESTJSONErrorCodes.UnknownChannel ||
          error.code === RESTJSONErrorCodes.MissingAccess)
      ) {
        return undefined;
      }
      throw error;
    }
  }

  public async getUserPermissions(user: User, channel: Channel): Promise<Permissions | undefined> {
    const channels = this.bot.channels;

    // This probably means that the Discord API is down
    assertIsDefined(channels);

    const discordChannel = await this.fetchDiscordChannel(channel.id);

    if (!discordChannel) {
      // The channel was deleted or the user has been kicked from the channel
      return new Permissions(false, false, false, false);
    }

    if (discordChannel instanceof DMChannel) {
      // You always have all permissions in DM and group channels
      return new Permissions(true, true, true, true);
    }

    // Covers both TextChannel and NewsChannel (announcement channels)
    if (discordChannel instanceof BaseGuildTextChannel) {
      try {
        // Check for the permissions
        const discordUser = discordChannel.members.get(user.id);
        assertIsDefined(discordUser);

        const discordPermissions = discordChannel.permissionsFor(discordUser);
        assertIsDefined(discordPermissions);

        const hasAccess = discordPermissions.has(PermissionsBitField.Flags.ViewChannel);
        const canWrite =
          hasAccess && discordPermissions.has(PermissionsBitField.Flags.SendMessages);
        const canEdit =
          hasAccess && discordPermissions.has(PermissionsBitField.Flags.ManageMessages);
        const canPin =
          hasAccess && discordPermissions.has(PermissionsBitField.Flags.ManageMessages);

        return new Permissions(hasAccess, canWrite, canEdit, canPin);
      } catch (error) {
        rollbar_client.reportCaughtError(
          `Failed to get permissions for text channel ${channel.label}`,
          error,
          this.logger,
        );
        throw error;
      }
    }

    this.logger.error(
      `Unexpected Discord channel type for channel ${channel.label}: ${discordChannel}`,
    );

    return undefined;
  }

  /** Determines if the user can send embedded links.
   *SS
   * @param user - The user to get the permission for.
   * @param channel - The channel to get the permission on.
   */
  public canEmbed(user: User, channel: Channel): boolean {
    const discordChannel = this.bot.channels.cache.get(channel.id);

    let canEmbed;

    if (discordChannel instanceof DMChannel) {
      // You always have all permissions in DM and group channels
      canEmbed = true;
    } else if (discordChannel instanceof BaseGuildTextChannel) {
      // Covers both TextChannel and NewsChannel (announcement channels)
      // Check for the permissions
      const discordUser = discordChannel.members.get(user.id);
      canEmbed = discordUser
        ? (discordChannel.permissionsFor(discordUser)?.has(PermissionsBitField.Flags.EmbedLinks) ??
          false)
        : false;
    } else {
      rollbar_client.warning('Unexpected Discord channel type for channel', channel, user);
      this.logger.error(`Unecpected Discord channel type for channel ${channel.label}.`);
      canEmbed = false;
    }

    return canEmbed;
  }

  public getOwners(): User[] {
    const ownerIds: string[] = ConfigManager.getBotConfig().discord.owners;
    return ownerIds.map((id) => new User(this, id));
  }

  private addGuildRemovalHandler(): void {
    this.bot.on('guildDelete', (guild) => this.onGuildRemoved(guild.id));
  }

  /** Removes the data of all channels that belong to the given guild.
   *
   * @param guildID - The ID of the guild that the bot was removed from.
   */
  private async onGuildRemoved(guildID: string): Promise<void> {
    for (const channel of this.getBotChannels()) {
      try {
        // The channels of the guild are already gone from the cache at this point, but so
        // are others that we can still access, e.g. DM channels.
        const discordChannel = await this.fetchDiscordChannel(channel.id);

        if (
          !discordChannel ||
          (discordChannel instanceof BaseGuildTextChannel && discordChannel.guildId === guildID)
        ) {
          this.onRemoved(channel);
        }
      } catch (error) {
        // Without an answer from Discord, keep the data
        rollbar_client.reportCaughtError(
          `Failed to check access to channel ${channel.label} after a guild removal`,
          error,
          this.logger,
        );
      }
    }
  }

  addChannelDeleteHandler(): void {
    this.bot.on('channelDelete', async (discordChannel) => {
      const channels = this.getBotChannels();

      // Search for the channel
      const channel = channels.find((ch) => discordChannel.id === ch.id);
      if (channel) {
        await this.onRemoved(channel);
      }
    });
  }

  public registerCommand(command: Command): void {
    if (!(command instanceof CommandGroup)) {
      throw new Error('Discord bot can only register a CommandGroup as its root command.');
    }

    // Build the slash command definitions from the top-level commands
    this.slashCommands = [];
    this.commandByName = new Map();

    for (const cmd of command.commands) {
      const builder = new SlashCommandBuilder()
        .setName(DiscordBot.toSlashCommandName(cmd.name))
        .setDescription(cmd.description.slice(0, 100));

      if (cmd instanceof CommandGroup) {
        // Command groups (e.g. TwoPartCommands) take free-text arguments, parsed the same
        // way as on Telegram, via a single string option.
        builder.addStringOption((option) =>
          option.setName('args').setDescription('Arguments for the command.').setRequired(false),
        );
      }

      if (cmd.role === UserRole.ADMIN || cmd.role === UserRole.OWNER) {
        // Hide admin/owner-only commands from the slash command picker for regular
        // members by default. This is only a UX/discoverability measure - Discord's
        // permission model has no concept of our bot-configured OWNER role, so
        // Command.execute's role check below remains the actual security boundary.
        builder.setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
      }

      this.slashCommands.push(builder.toJSON());
      this.commandByName.set(builder.name, cmd);
    }

    this.bot.on('interactionCreate', async (interaction) => {
      if (!interaction.isChatInputCommand()) {
        return;
      }

      const cmd = this.commandByName.get(interaction.commandName);
      if (!cmd) {
        this.logger.warn(`Received unknown slash command '${interaction.commandName}'.`);
        return;
      }

      const channel = this.getChannelByID(interaction.channelId);
      const user = new User(this, interaction.user.id);
      const argsString = interaction.options.getString('args') ?? '';
      const now = new Date();
      // Use the interaction's own creation time (clamped in case of clock skew) so that
      // /ping and command-duration logging measure actual delivery latency, rather than
      // just the time since this handler started running.
      const timestamp = interaction.createdAt > now ? now : interaction.createdAt;
      const message = new Message(user, channel, argsString, timestamp);
      // The command's own trigger has already been matched by Discord (it invoked this
      // exact slash command), so we only need to carry the remaining free text along as
      // the 'group' the command's regex-based argument parsing expects.
      const groupString = DiscordBot.toCommandGroupArgs(argsString);
      const fakeMatch = { groups: { group: groupString } } as unknown as RegExpMatchArray;

      try {
        // Interactions must be acknowledged within 3 seconds. The command's actual reply is
        // sent as a normal channel message below, so this placeholder is deleted afterwards.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      } catch (error) {
        rollbar_client.reportCaughtError(
          `Failed to acknowledge Discord interaction for command '${interaction.commandName}'`,
          error,
          this.logger,
        );
        return;
      }

      try {
        await cmd.execute(message, fakeMatch);
      } catch (error) {
        rollbar_client.reportCaughtError(
          `Failed to execute Discord command '${interaction.commandName}'`,
          error,
          this.logger,
        );
      } finally {
        await interaction.deleteReply().catch(() => undefined);
      }
    });
  }

  public async start(): Promise<boolean> {
    // Startup check
    if (!this.enabled) {
      throw new Error(`Bot ${this.name} is not enabled.`);
    }
    assertIsDefined(this.token, `Token is undefined`);

    // Add handlers
    this.addGuildRemovalHandler();
    this.addChannelDeleteHandler();

    // Set up the pubsub subscriptions
    this.setupUpdaterSubscription();
    this.setupEveryoneSubscription();

    // client.application (and client.user) are only guaranteed to be populated once the
    // client emits 'clientReady' - login() itself can resolve before that happens, since
    // the underlying gateway shard reports its own low-level ready state first. Attach the
    // listener before logging in to avoid a race with the event firing early.
    const clientReady = new Promise<void>((resolve) => {
      this.bot.once(Events.ClientReady, () => resolve());
    });

    // Start the bot
    await this.bot.login(this.token);
    await clientReady;
    this.isRunning = true;

    // Register the slash commands with Discord
    if (this.bot.application) {
      try {
        await this.bot.application.commands.set(this.slashCommands);
      } catch (error) {
        rollbar_client.reportCaughtError(
          `Failed to register Discord slash commands`,
          error,
          this.logger,
        );
      }
    } else {
      rollbar_client.warning(
        'Discord application not found, could not register slash commands',
        this.bot,
      );
      this.logger.error('Discord application not found, could not register slash commands');
    }

    // Setup the user
    const user = this.bot.user;
    if (!user) {
      rollbar_client.warning('Bot user not found', this.bot);
      this.logger.error('Bot user not found');
    }

    // Initialize user name and user tag
    this.userName = user?.username ?? 'UNKNOWN';
    this.userTag = `<@!${user?.id ?? 'UNKNOWN'}>`;

    const presence: PresenceData = {
      status: 'online',
      activities: [{ name: `v${ProjectManager.getVersionNumber()}`, type: ActivityType.Playing }],
    };

    // Setup presence
    try {
      this.bot.user?.setPresence(presence);
    } catch (error) {
      rollbar_client.reportCaughtError(`Failed to setup bot presence`, error, this.logger);
      throw error;
    }
    return true;
  }

  public stop(): void {
    this.bot.destroy();
    this.isRunning = false;
    this.cleanupSubscriptions();
    this.logger.info(`Stopped bot.`);
  }

  public async sendMessage(channel: Channel, message: BotMessage): Promise<boolean> {
    try {
      // Check if the bot can write to this channel
      const user = await this.getUser();
      const permissions = await this.getUserPermissions(user, channel);

      if (!permissions) {
        rollbar_client.warning(
          'Failed to get user permissions while sending to channel',
          channel,
          user,
        );
        this.logger.error(
          `Failed to get user permissions while sending to channel ${channel.label}`,
        );
        return false;
      }

      if (!permissions.canWrite) {
        if (this.removeData(channel)) {
          this.logger.warn(`Can't write to channel ${channel.label}, removing all data.`);
        }
        return false;
      }
    } catch (error) {
      rollbar_client.reportCaughtError(
        `Failed to get user permissions while sending to channel ${channel.label}`,
        error,
        this.logger,
      );
      return false;
    }

    // An embed is the richest form, so a notification prefers one.
    if (message instanceof Notification && this.canEmbed(await this.getUser(), channel)) {
      try {
        return await this.sendToChannel(channel, '', this.embedFromNotification(message));
      } catch (error) {
        this.logger.error(`Failed to send message to channel ${channel.label}:\n${error}`);
        return false;
      }
    }

    // Outside an embed Discord shows the markup of a masked link rather than
    // resolving it, so the URL has to be spelled out.
    const document = DiscordBot.documentFrom(message);
    const messageText = fitDocument(
      document,
      (tree) => renderDiscord(tree, { masked: false }),
      DISCORD_MESSAGE,
    );

    try {
      return await this.sendToChannel(channel, messageText);
    } catch (error) {
      this.logger.error(`Failed to send message to channel ${channel.label}:\n${error}`);
      return false;
    }
  }

  /** Turns anything a bot can be asked to send into one tree. */
  private static documentFrom(message: BotMessage): RootNode {
    if (typeof message === 'string') {
      // A bare string is literal text, so it is escaped rather than parsed.
      return doc(paragraph(text(message)));
    }
    return message instanceof Notification ? message.toDocument() : message;
  }

  public embedFromNotification(notification: Notification): APIEmbed {
    const embed: EmbedBuilder = new EmbedBuilder();

    // Title. An embed renders no markup in its title, author or footer, so
    // those fields take plain text.
    const title = notification.title
      ? StrUtil.naturalLimit(notification.title.text, DISCORD_EMBED_TITLE)
      : '';
    const author = notification.author
      ? StrUtil.naturalLimit(notification.author.text, DISCORD_EMBED_AUTHOR)
      : '';
    const footer = notification.footer
      ? StrUtil.naturalLimit(notification.footer.text, DISCORD_EMBED_FOOTER)
      : '';

    if (notification.title) {
      embed.setTitle(title);

      if (notification.title.link) {
        embed.setURL(notification.title.link);
      }
    }
    // Author
    if (notification.author) {
      embed.setAuthor({
        name: author,
        iconURL: notification.author?.icon,
        url: notification.author?.link,
      });
    }
    // Color
    if (notification.color) {
      embed.setColor(notification.color as HexColorString);
    }
    // An image the post opens or closes with is shown in the embed's own image
    // slot rather than as a link in the text; failing that, the first image in
    // the post is shown there too, but also stays in the text. Only while that
    // slot is free: an image the notification already carries would otherwise
    // lose this one.
    const cover =
      notification.content && !notification.image
        ? extractCoverImage(notification.content)
        : undefined;
    const coverUrl = cover?.image ? sanitizeUrl(cover.image.url) : '';
    // An image whose URL cannot be used stays where it was, rather than being
    // taken out of the text and then shown nowhere.
    const content = coverUrl ? cover?.document : notification.content;

    // Description. The embed carries the title itself, so the body leaves it out.
    if (content && content.children.length > 0) {
      // Discord rejects the whole embed on the sum of its fields, so what is
      // left of that allowance bounds the body just as its own limit does.
      const budget = Math.min(
        DISCORD_EMBED_DESCRIPTION,
        DISCORD_EMBED_TOTAL - title.length - author.length - footer.length,
      );
      const description = fitDocument(
        content,
        (tree) => renderDiscord(tree, { masked: true }),
        budget,
      );

      if (description !== '') {
        embed.setDescription(description);
      }
    }
    // Footer
    if (notification.footer) {
      embed.setFooter({
        text: footer,
        iconURL: notification.footer.icon,
      });
    }
    // Image
    const image = notification.image || coverUrl;
    if (image) {
      embed.setImage(image);
    }
    // Thumbnail
    if (notification.thumbnail) {
      this.logger.debug(`ThumbnailUrl: '${notification.thumbnail}'`);
      embed.setThumbnail(notification.thumbnail);
    }
    // Timestamp
    if (notification.timestamp) {
      embed.setTimestamp(notification.timestamp);
    }

    return embed.toJSON();
  }

  private async sendToChannel(channel: Channel, text: string, embed?: APIEmbed): Promise<boolean> {
    const botChannels = this.bot.channels;
    let discordChannel;
    try {
      discordChannel = botChannels.cache.get(channel.id);
    } catch (error) {
      rollbar_client.reportCaughtError(
        `Failed to get discord channel ${channel.label}`,
        error,
        this.logger,
      );
      return false;
    }

    if (!discordChannel) {
      return false;
    }

    const discordMessage: MessageCreateOptions = {
      // The string is not allowed to be empty
      content: text || undefined,
      embeds: embed ? [embed] : undefined,
    };

    try {
      // Covers DMChannel, TextChannel, NewsChannel (announcement channels), and any other
      // channel type that supports .send() - unlike the previous DMChannel/TextChannel-only
      // check, which silently dropped replies in e.g. announcement channels.
      if (discordChannel.isSendable()) {
        await discordChannel.send(discordMessage);
        return true;
      }
    } catch (error) {
      rollbar_client.reportCaughtError(
        `Failed to send message to channel ${channel.label}`,
        error,
        this.logger,
      );
    }
    return false;
  }
}
