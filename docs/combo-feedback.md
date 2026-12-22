# Combo chart feedback switch

`/team combo_feedback` controls the feedback form at `tripsit.me/combo/feedback`. Anyone with a team role
(`TEAM_ROLES`) can use it in the TripSit server:

- `/team combo_feedback state:Off` closes the form. The website follows within about 15 seconds.
- `/team combo_feedback state:On` opens it again.
- `/team combo_feedback` on its own says whether the form is on or off.

The switch is `discord_guilds.combo_feedback_enabled`, so it survives restarts. The website reads it from the public
`GET /api/v2/combo-feedback`, which answers `{ "enabled": true }` or `{ "enabled": false }`. UAT and production have
separate databases, so each bot switches its own site.
