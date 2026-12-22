/* eslint-disable @stylistic/max-len */
import { stripIndents } from 'common-tags';
import { DateTime } from 'luxon';
import tripbotDb from '../../prisma/tripbot/client';
import moodleDb from '../../prisma/moodle/client';
import { getKeycloakUserByDiscordId } from '../utils/keycloak';

const F = f(__filename);

type MoodleProfile = {
  fullName: string,
  institution: string | null,
  department: string | null,
  completedCourses: string[],
  incompleteCourses: string[],
};

type MoodleInfo = {
  title: string,
  description: string,
  url: string,
  footer: string,
};

export async function help():Promise<MoodleInfo> {
  return {
    title: 'TripSitLearn Info',
    description: stripIndents`[TripSit Learn: Your Gateway to Harm Reduction Knowledge](${env.MOODLE_URL})

    Join us on a transformative journey of learning and growth! At TripSit, we're committed to fostering a responsible understanding of drug use. With this in mind, we're excited to present our pioneering course—"How to Be a TripSitter", which is entirely free and open for everyone.

    With the /learn profile command, you can proudly display your educational journey, featuring the courses you've triumphantly completed
    
    **As the beauty of learning knows no bounds, your learn profile is available discord-wide, wherever TripBot is present.**
    
    Therefore, you can take your learning profile anywhere on the Discord platform, showcasing your commitment to harm reduction wherever you go!

    There's nothing to pair by hand: sign in to TripSit Learn with a TripSit account that has your Discord connected, and TripBot finds your courses from your Discord ID when you use /learn profile or click the button to become a helper.
    
    We heartily welcome other communities to join hands with TripSit and contribute their unique learning courses to our thriving platform. If this sounds exciting to you, we would love to hear from you. Please, don't hesitate to reach out!
    `,
    url: env.MOODLE_URL,
    footer: 'Thanks for your interest!',
  };
}

/** The username of the one active Moodle account that belongs to this Keycloak user, or null. */
async function findMoodleUsername(
  keycloakId: string,
  verifiedEmail: string | null,
): Promise<string | null> {
  const activeUser = {
    mnethostid: 1, deleted: false, confirmed: true, suspended: false,
  };

  try {
    // Moodle's OpenID Connect plugin keeps the Keycloak user ID. This table also holds tokens: never select those.
    const logins = await moodleDb.mdl_auth_oidc_token.findMany({
      where: { oidcuniqid: keycloakId, userid: { gt: 0 } },
      select: { userid: true },
    });
    if (logins.length > 0) {
      const users = await moodleDb.mdl_user.findMany({
        where: { ...activeUser, id: { in: logins.map(login => login.userid) } },
        select: { username: true },
        take: 2,
      });
      if (users.length === 1) return users[0].username;
    }
  } catch (err) {
    // The table may be unreadable for the bot's Moodle login. If Moodle itself is down, the next query throws too.
    log.warn(F, `findMoodleUsername: could not read the OpenID Connect logins: ${err}`);
  }

  if (!verifiedEmail) return null;
  const users = await moodleDb.mdl_user.findMany({
    where: { ...activeUser, email: verifiedEmail },
    select: { username: true },
    take: 2,
  });
  // Moodle can allow several accounts per email, and then there is no telling which one is theirs
  return users.length === 1 ? users[0].username : null;
}

/**
 * Links a Discord user to their TripSit Learn account through the TripSit (Keycloak) account that both sign in with.
 * Only call this for the person who is asking: it stores the link on their record.
 */
export async function linkByDiscordId(discordId: string): Promise<'linked' | 'not_found' | 'failed'> {
  try {
    const keycloakUser = await getKeycloakUserByDiscordId(discordId);
    if (!keycloakUser?.id) return 'not_found';

    const username = await findMoodleUsername(
      keycloakUser.id,
      keycloakUser.emailVerified && keycloakUser.email ? keycloakUser.email : null,
    );
    if (!username) return 'not_found';

    await tripbotDb.users.upsert({
      where: { discord_id: discordId },
      create: { discord_id: discordId, moodle_id: username },
      update: { moodle_id: username },
    });
    return 'linked';
  } catch (err) {
    log.error(F, `linkByDiscordId: lookup failed: ${err}`);
    return 'failed';
  }
}

export async function unlink(
  discordId?:string,
  matrixId?:string,
):Promise<string> {
  const userData = discordId
    ? await tripbotDb.users.findUnique({
      where: {
        discord_id: discordId,
      },
    })
    : await tripbotDb.users.findFirst({
      where: {
        matrix_id: matrixId as string,
      },
    });

  if (!userData) {
    return 'No user found with that Discord or Matrix ID.';
  }

  // Only report success once the link is really cleared
  try {
    await tripbotDb.users.update({
      where: {
        id: userData.id,
      },
      data: {
        moodle_id: null,
      },
    });
    log.debug(F, `unlink: unlinked moodle account for user ${userData.id}`);
  } catch (err) {
    log.error(F, `unlink: failed to unlink moodle account for user ${userData.id}: ${err}`);
    return 'Something went wrong, so the TripSitLearn account is still linked. Please try again later!';
  }

  return stripIndents`You have unlinked your Discord account with TripSitLearn!
  It will be linked again if you view your own /learn profile or click the button to become a helper.`;
}

export async function profile(
  discordId?:string,
  matrixId?:string,
):Promise<MoodleProfile> {
  let moodleProfile = {} as MoodleProfile;

  const userData = discordId
    ? await tripbotDb.users.findUnique({
      where: {
        discord_id: discordId,
      },
    })
    : await tripbotDb.users.findFirst({
      where: {
        matrix_id: matrixId as string,
      },
    });

  if (!userData?.moodle_id) {
    return moodleProfile;
  }

  // No separate connectivity probe: a Moodle outage shows up as an error from the lookups themselves, and only
  // the fields the profile uses are fetched.
  let moodleUserData;
  let moodleEnrollments;
  try {
    moodleUserData = await moodleDb.mdl_user.findUnique({
      where: {
        mnethostid_username: {
          username: userData.moodle_id,
          mnethostid: 1,
        },
      },
      select: {
        id: true,
        firstname: true,
        lastname: true,
        institution: true,
        department: true,
      },
    });

    if (!moodleUserData) {
      return moodleProfile;
    }

    moodleEnrollments = await moodleDb.mdl_user_enrolments.findMany({
      where: {
        userid: moodleUserData.id,
      },
      select: {
        enrol: {
          select: {
            course: {
              select: {
                fullname: true,
                completions: {
                  where: {
                    userid: moodleUserData.id,
                  },
                  select: {
                    timecompleted: true,
                  },
                },
              },
            },
          },
        },
      },
    });
  } catch (err) {
    log.warn(F, `profile: Moodle database is unreachable: ${err}`);
    global.moodleConnection = {
      status: false,
      date: DateTime.now(),
    };
    return moodleProfile;
  }

  let completedCourses:string[] = [];
  let incompleteCourses:string[] = [];
  if (moodleEnrollments.length > 0) {
    // Get an array of courses the user has completed
    completedCourses = moodleEnrollments
      .filter(enrollment => enrollment.enrol.course.completions.length > 0 && enrollment.enrol.course.completions[0].timecompleted !== null)
      .map(enrollment => enrollment.enrol.course.fullname);

    incompleteCourses = moodleEnrollments
      .filter(enrollment => enrollment.enrol.course.completions.length === 0 || enrollment.enrol.course.completions[0].timecompleted === null)
      .map(enrollment => enrollment.enrol.course.fullname);
  }

  moodleProfile = {
    fullName: `${moodleUserData.firstname} ${moodleUserData.lastname}`,
    institution: moodleUserData.institution,
    department: moodleUserData.department,
    completedCourses,
    incompleteCourses,
  };

  return moodleProfile;
}
