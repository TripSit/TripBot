# Team roster setup

In the configured TripSit server, an administrator with Manage Server can run
`/team roster create`. The bot publishes a new message in the source channel and leaves the original in place.

Provide the source message link and a space-separated list of role mentions or role IDs in the same order as
the source's **Current Team:** and **Held By:** lines. Use `-` for a line that should remain unchanged.
The source must be a text message in a server text channel. The bot needs View Channel, Read Message History,
Send Messages and Embed Links permissions there. The Server Members intent must be enabled.

The bot updates the linked message after relevant role changes and member departures, and refreshes it on startup.
Mentions do not notify members. Use `/team roster refresh` to retry a failed update, or `/team roster unlink` to stop
updates while leaving the message in place. To change the role mapping, unlink and create a new roster.

The roster must fit within Discord's 4,096-character embed description limit. Longer rosters are rejected.
