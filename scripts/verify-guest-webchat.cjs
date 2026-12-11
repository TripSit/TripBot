/* Live opt-in development check. Creates only disposable Discord channels/role and a new local database. */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
require('dotenv').config({ quiet: true });
require('ts-node').register({ transpileOnly: true });
require('tsconfig-paths/register');
const { Pool } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('../src/prisma/tripbot/generated');
const { Client, GatewayIntentBits, ChannelType, PermissionFlagsBits, Events, MessageFlags } = require('discord.js');
const { once } = require('node:events');
const DEV_GUILD = '960606557622657026';
const databaseName = `webchat_validation_${Date.now()}`;
let admin; let testPool; let db; let client; let parent; let meta; let role; let createdDatabase = false;
async function main() {
  assert.notEqual(process.env.NODE_ENV, 'production');
  assert.equal(process.env.DISCORD_GUILD_ID, DEV_GUILD, 'Development guild required');
  const source = new URL(process.env.PRISMA_DB_URL);
  assert.equal(source.hostname, 'tripbot_database', 'Only the local Docker database is permitted');
  admin = new Pool({ connectionString: source.href });
  await admin.query(`CREATE DATABASE "${databaseName}"`); createdDatabase = true;
  source.pathname = `/${databaseName}`;
  testPool = new Pool({ connectionString: source.href });
  await testPool.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
  await testPool.query(readFileSync('/tmp/webchat-schema.sql', 'utf8'));
  // Recreate the feature tables with the actual migration, so this validates migration SQL too.
  await testPool.query('DROP TABLE webchat_bans; DROP TABLE webchat_controls; DROP TYPE webchat_mode; DROP TABLE webchat_requests; DROP TABLE webchat_sessions;');
  await testPool.query(['20261209180000_guest_webchat', '20261210020000_webchat_abuse_controls', '20261211180000_webchat_ban_reason', '20261211200000_webchat_pause_until']
    .map(migration => readFileSync(`src/prisma/tripbot/migrations/${migration}/migration.sql`, 'utf8')).join('\n'));
  require('node:child_process').execFileSync('node', ['node_modules/prisma/build/index.js', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'src/prisma/tripbot/schema.prisma', '--exit-code'], { env: { ...process.env, PRISMA_DB_URL: source.href }, stdio: 'pipe' });
  console.log('PASS: actual guest migration matches the Prisma schema with no drift.');
  db = new PrismaClient({ adapter: new PrismaPg(testPool) }); global.db = db;
  require('../src/global/utils/env.config');
  // Keep output content-free. Only synthetic test messages are ever sent.
  global.f = () => 'webchat-test'; global.log = { info() {}, warn() {}, error() {}, debug() {}, http() {} };
  const { isQueuedTicketRename } = require('../src/discord/utils/ticketIcons');
  client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
    // As in src/discord/discord.ts: a queued ticket rename past Discord's two-per-ten-minutes limit is
    // retried later instead of holding up the guest's request.
    rest: { rejectOnRateLimit: data => data.sublimitTimeout > 0 && isQueuedTicketRename(data.majorParameter) },
  });
  global.discordClient = client;
  const ready = once(client, Events.ClientReady);
  await client.login(process.env.DISCORD_CLIENT_TOKEN); await ready;
  const guild = await client.guilds.fetch(DEV_GUILD);
  role = await guild.roles.create({ name: 'Webchat temporary test helper', permissions: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageThreads, PermissionFlagsBits.SendMessagesInThreads] });
  const overwrites = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageThreads, PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ManageWebhooks] },
    { id: role.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageThreads, PermissionFlagsBits.SendMessagesInThreads] },
  ];
  parent = await guild.channels.create({ name: 'webchat-integration-test', type: ChannelType.GuildText, permissionOverwrites: overwrites });
  meta = await guild.channels.create({ name: 'webchat-integration-staff-test', type: ChannelType.GuildText, permissionOverwrites: overwrites });
  await db.discord_guilds.create({ data: { id: guild.id, channel_tripsit: parent.id, channel_tripsitmeta: meta.id, role_tripsitter: role.id } });
  const service = require('../src/api/v2/webchat/webchat.service');
  service.registerGuestChatEvents(client);
  const first = await service.newGuestSession();
  const second = await service.newGuestSession();
  await service.startGuestRequest(first.session, 'Test visitor', '', 'Synthetic request: testing the new webchat. No help required.');
  await service.startGuestRequest(second.session, 'Test visitor', '', 'Second isolated synthetic request.');
  const a = await db.webchat_sessions.findUniqueOrThrow({ where: { id: first.session.id } });
  const b = await db.webchat_sessions.findUniqueOrThrow({ where: { id: second.session.id } });
  assert.ok(a.ready_at); assert.ok(b.ready_at);
  const threadA = await service.guestThread(a);
  const threadB = await service.guestThread(b);
  assert.notEqual(threadA.id, threadB.id);
  assert.equal(threadA.type, ChannelType.PrivateThread);
  const requestId = randomUUID();
  const result = await service.sendGuestMessage(a, requestId, 'Synthetic visitor message.');
  assert.equal(result.uncertain, false);
  assert.equal((await service.sendGuestMessage(a, requestId, 'Synthetic visitor message.')).messageId, result.messageId);
  assert.equal(await service.supportReady(), true, 'The temporary support setup should be ready');
  // A guest's link is posted without a preview. If the delivery ID's database write is lost, a retry
  // finds the posted message in the thread instead of posting a copy.
  const lost = randomUUID();
  const linkText = 'Synthetic link https://tripsit.me without a preview.';
  const posted = await service.sendGuestMessage(a, lost, linkText);
  const postedMessage = await threadA.messages.fetch({ message: posted.messageId, force: true });
  assert.ok(postedMessage.flags.has(MessageFlags.SuppressEmbeds), 'Guest links must not unfurl');
  await db.webchat_requests.update({ where: { session_id_request_id: { session_id: a.id, request_id: lost } }, data: { message_id: null } });
  assert.deepEqual(await service.sendGuestMessage(a, lost, linkText), { messageId: posted.messageId, uncertain: false });
  assert.equal((await threadA.messages.fetch({ limit: 20, cache: false })).filter(message => message.content === linkText).size, 1);
  // A reservation whose message never reached the thread is reported as not delivered, so it can be sent again.
  const neverSent = randomUUID();
  await db.webchat_requests.create({ data: { session_id: a.id, request_id: neverSent, created_at: new Date(Date.now() - 60000) } });
  await assert.rejects(service.sendGuestMessage(a, neverSent, 'Synthetic message that was never posted.'), error => error.status === 502 && error.code === 'NOT_SENT');
  assert.equal(await db.webchat_requests.count({ where: { request_id: neverSent } }), 0);
  console.log('PASS: setup check, link previews off, lost-write delivery check, and not-delivered answer confirmed.');
  const event = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Gateway message not received')), 15000);
    const listener = message => {
      if (message.channelId === threadA.id && message.content === 'Synthetic helper reply.') { clearTimeout(timer); client.off('messageCreate', listener); resolve(message); }
    };
    client.on('messageCreate', listener);
  });
  const helper = await threadA.send({ content: 'Synthetic helper reply.', allowedMentions: { parse: [] } });
  const observed = await event;
  assert.equal(observed.content, 'Synthetic helper reply.');
  const stateA = await service.guestState(a);
  const stateB = await service.guestState(b);
  assert.ok(stateA.messages.some(message => message.id === result.messageId));
  assert.ok(stateA.messages.some(message => message.id === helper.id));
  assert.ok(!stateB.messages.some(message => message.id === result.messageId || message.id === helper.id));
  console.log('PASS: real intake creates separate private TRIPSIT tickets; webhook posting, retry deduplication, Gateway content, and guest isolation confirmed.');
  const helperButton = require('../src/discord/utils/webchatControls').default;
  async function control(action, target = a) {
    let reply;
    await helperButton({ customId: `${action}~web:${target.id}`, guild, guildId: guild.id, channelId: meta.id,
      user: client.user, deferReply: async () => {}, editReply: async text => { reply = text; } });
    assert.ok(['Done.', 'Conversation resolved. The guest can still reply until they end the chat.', 'Guest access revoked.'].includes(reply), `Helper control failed: ${action}`);
  }
  await control('tripsitmeOwned');
  assert.equal((await service.guestState(a)).status, 'OWNED');
  await control('tripsitmeMeta');
  const ticketA = await db.user_tickets.findUniqueOrThrow({ where: { id: a.ticket_id } });
  assert.ok(ticketA.meta_thread_id);
  const staffThread = await client.channels.fetch(ticketA.meta_thread_id);
  const staffNote = await staffThread.send('Synthetic staff-only note.');
  assert.ok(!(await service.guestState(a)).messages.some(message => message.id === staffNote.id));
  await control('tripsitmeBackup');
  await control('tripsitmeTeamClose');
  console.log('PASS: existing ownership, staff discussion, backup, and team resolution controls work for guests; staff notes stay out of webchat.');
  assert.equal((await service.guestState(a)).status, 'RESOLVED');
  assert.equal((await service.sendGuestMessage(a, randomUUID(), 'Synthetic follow-up after team resolution.')).uncertain, false);
  assert.equal(await service.canRestartGuestSession(first.secret), false);
  console.log('PASS: team resolution keeps the guest conversation open, as it does for Discord members.');
  await service.resolveGuest(a);
  assert.equal((await service.guestState(a)).status, 'CLOSED');
  await assert.rejects(service.sendGuestMessage(a, randomUUID(), 'Must not send'), error => error.status === 409);
  assert.equal(await service.canRestartGuestSession(first.secret), true);
  console.log('PASS: the guest ending the chat blocks further webhook sends and allows a new conversation.');
  const ticketB = await db.user_tickets.findUniqueOrThrow({ where: { id: b.ticket_id } });
  await service.deleteGuestData(a); await service.deleteGuestData(b);
  // The guest's support threads go; the staff discussion stays for moderation, with a note.
  await assert.rejects(client.channels.fetch(threadA.id), error => error.code === 10003);
  await assert.rejects(client.channels.fetch(threadB.id), error => error.code === 10003);
  const keptStaffThread = await client.channels.fetch(ticketA.meta_thread_id);
  const staffMessages = await keptStaffThread.messages.fetch({ limit: 10 });
  assert.ok(staffMessages.some(message => message.content.includes('deleted their support conversation')));
  assert.equal(await db.webchat_requests.count(), 0);
  (await db.webchat_sessions.findMany()).forEach(session => {
    assert.equal(session.display_name, null);
    assert.notEqual(session.secret_hash, first.session.secret_hash);
    assert.notEqual(session.secret_hash, second.session.secret_hash);
  });
  assert.equal(await db.user_tickets.count({ where: { id: { in: [ticketA.id, ticketB.id] }, thread_id: null, status: 'CLOSED' } }), 2);
  console.log('PASS: guest deletion removes support threads, names, delivery IDs and browser access; staff records stay for retention.');
}
main().catch(error => { console.error(`FAIL: ${error.name}, code ${error.code ?? "unknown"}, detail ${JSON.stringify(error.meta ?? {})}`); process.exitCode = 1; }).finally(async () => {
  // Delete only resources created by this run; never touch the normal support configuration.
  try {
    if (parent) await parent.delete();
    if (meta) await meta.delete();
    if (role) await role.delete();
  } catch { console.error('Temporary Discord resource cleanup failed; inspect the test channels.'); process.exitCode = 1; }
  if (client) client.destroy();
  if (db) await db.$disconnect();
  if (testPool && !testPool.ended) await testPool.end();
  if (createdDatabase) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
  if (admin) await admin.end();
  console.log('Temporary Discord resources and isolated local database cleaned up.');
  // A ticket rename may still be waiting out Discord's limit; nothing it would rename exists now.
  process.exit();
});