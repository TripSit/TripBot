import {
  GuildBanAddEvent,
} from '../@types/eventDef';

const F = f(__filename);

export const guildBanAdd: GuildBanAddEvent = {
  name: 'guildBanAdd',
  async execute(ban) {
    log.info(F, `Ban ${ban.user} was added.`);
  },
};

export default guildBanAdd;
