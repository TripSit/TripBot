import type { APIInteractionGuildMember, GuildMember } from 'discord.js';
import { TEAM_ROLES } from './roleGroups';

/** Helpers shared by /team and team mediation. */

export function isTeamMember(member: GuildMember | APIInteractionGuildMember | null): boolean {
  if (!member) return false;
  const roles = Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()];
  return roles.some(role => TEAM_ROLES.includes(role));
}

// An embed description holds at most 4096 characters, and all embeds in one message 6000 together, so each page of
// a document gets its own message, with room left for the title and footer.
export const PAGE_LENGTH = 4000;
const SEPARATORS = ['\n\n', '\n', ' '];

/**
 * Splits text into pages of at most `maxLength` characters, breaking between paragraphs where possible, then between
 * lines, then between words, and only cuts a word that is longer than a whole page.
 */
export function splitDocument(text: string, maxLength = PAGE_LENGTH, separators = SEPARATORS): string[] {
  if (text.length <= maxLength) return [text];
  const [separator, ...finer] = separators;
  if (separator === undefined) {
    return Array.from(
      { length: Math.ceil(text.length / maxLength) },
      (_, i) => text.slice(i * maxLength, (i + 1) * maxLength),
    );
  }
  const pages: string[] = [];
  let page = '';
  text.split(separator).flatMap(part => splitDocument(part, maxLength, finer)).forEach(part => {
    if (page && page.length + separator.length + part.length > maxLength) {
      pages.push(page);
      page = part;
    } else {
      page = page ? `${page}${separator}${part}` : part;
    }
  });
  pages.push(page);
  return pages.map(entry => entry.trim()).filter(Boolean);
}
