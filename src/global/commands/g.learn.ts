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

    Simply use the /learn command to pair your TripSit Learn account with your Discord account. Don't worry, your email is solely for account validation, guaranteeing that it won't be stored in the bot or shared anywhere else.

    (In fact: If you've hidden your email on the moodle, the bot won't be able to verify your account. Make sure to make your email public for the bot to be able to verify your account, and then you can make it private again!)
    
    We heartily welcome other communities to join hands with TripSit and contribute their unique learning courses to our thriving platform. If this sounds exciting to you, we would love to hear from you. Please, don't hesitate to reach out!
    `,
    url: env.MOODLE_URL,
    footer: 'Thanks for your interest!',
  };
}

export async function link(
  email:string,
  discordId:string,
):Promise<string> {
  const userData = await tripbotDb.users.findUnique({
    where: {
      discord_id: discordId,
    },
  });

  log.debug(F, `userData: ${JSON.stringify(userData)}`);

  if (!userData) {
    return 'No user found with that Discord or Matrix ID.';
  }

  const moodleUserData = await moodleDb.mdl_user.findFirst({
    where: {
      email,
    },
  });

  if (!moodleUserData) {
    return 'No user found with that email address.';
  }

  log.debug(F, `moodleUserData: ${JSON.stringify(moodleUserData.username)}`);

  const result = await tripbotDb.users.update({
    where: {
      id: userData.id,
    },
    data: {
      moodle_id: moodleUserData.username,
    },
  });

  log.debug(F, `result: ${JSON.stringify(result)}`);

  return stripIndents`You have linked the moodle account - ${email} (${moodleUserData.username}) - with Discord account ${discordId}
  Use the /learn profile command to see the profile!`;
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

    await tripbotDb.users.update({ where: { discord_id: discordId }, data: { moodle_id: username } });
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
  Use the /learn link command if you ever want to link your account again!`;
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
