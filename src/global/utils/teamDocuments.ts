/* eslint-disable @stylistic/max-len */
import type { team_document_type } from '@db/tripbot';
import { stripIndents } from 'common-tags';

/*
 * The documents shown by /team agreement and /team terms.
 *
 * Editing: `content` is Discord markdown (**bold**, *italic*, `- ` bullets). Keep each paragraph on one line and
 * separate paragraphs with a blank line; leading indentation is stripped. Escape backticks as \` and write a literal
 * ${ as \${. Long documents are split across several messages automatically, and the Accept button only appears
 * after the last part.
 *
 * Versioning: change `version` whenever a change should be accepted again (for example '1.0' to '1.1'). Every team
 * member then sees the new text and must accept it; their earlier acceptances stay on record. Leave the version
 * alone for typo fixes that nobody needs to re-accept. Use only letters, digits, dots and dashes: the version is
 * part of the Accept button's ID.
 */

export type TeamDocument = {
  /** The embed title, also used in the acceptance confirmation. */
  title: string;
  /** The version members accept. */
  version: string;
  /** The full text of the document. */
  content: string;
};

export const TEAM_DOCUMENTS: Record<team_document_type, TeamDocument> = {
  AGREEMENT: {
    title: 'TripSit Team Agreement',
    version: '1.0',
    content: stripIndents`
      *Placeholder text: replace with the approved Team Agreement before asking the team to accept it.*

      **1. Purpose**
      This agreement sets out what TripSit and its team members can expect from each other. It applies to everyone who holds a TripSit team role, whatever their position.

      **2. What we ask of team members**
      - Treat members, guests and fellow volunteers with respect and patience.
      - Follow TripSit's harm-reduction guidance and established information sources.
      - Hand over situations that are beyond your training or role to the appropriate team.
      - Take a break when you need one, and tell a team lead if you will be away for a while.

      **3. Confidentiality**
      Keep private conversations, team channels and member information confidential. Do not share screenshots or details outside TripSit's team spaces.

      **4. Conflicts of interest**
      Tell a team lead about anything that could affect your judgement as a team member, and step back from decisions where you have a personal stake.

      **5. Stepping back**
      You may leave the team at any time. Let a team lead know so your access can be handed over.

      By clicking **Accept Agreement** you confirm that you have read this agreement and will follow it.
    `,
  },
  TERMS: {
    title: 'TripSit Team Terms of Service',
    version: '1.0',
    content: stripIndents`
      *Placeholder text: replace with the approved Team Terms of Service before asking the team to accept them.*

      **1. Scope**
      These terms apply to your use of TripSit's team roles, channels, tools and accounts. They add to, and do not replace, the rules that apply to every member of the TripSit community.

      **2. Access and accounts**
      - Team access is personal: do not share it or let anyone else act through your account.
      - Use team tools and channels only for TripSit work.
      - Report a lost or compromised account to a team lead straight away.

      **3. Handling information**
      Reports, tickets and moderation records you can see as a team member may only be used for TripSit work, and must not be copied outside TripSit's tools.

      **4. Changes to these terms**
      When these terms change, their version number changes and you will be asked to accept the new version with \`/team terms\`.

      **5. Ending team access**
      TripSit may change or remove team access. Your obligations about confidential information continue after you leave the team.

      By clicking **Accept Terms** you confirm that you have read and agree to these terms.
    `,
  },
};
