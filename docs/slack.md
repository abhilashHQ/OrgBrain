# slack

Connect Slack on the Connectors page to index messages. The optional answering bot uses Socket Mode for mentions,
DMs, memory buttons and proactive replies. Neither needs a public URL.

1. Create a free workspace at https://slack.com/get-started#/createnew. The demo one is called "Redwood Inference".
2. Go to https://api.slack.com/apps, click "Create New App", then "From a manifest". Pick the workspace and paste the
   contents of [`deploy/slack-manifest.yaml`](../deploy/slack-manifest.yaml). Review and create.
3. Under "Install App", install the app and copy the Bot User OAuth Token (`xoxb-`). For an existing app, update the
   manifest and reinstall to grant `groups:read`, `groups:history` and `users:read.email`.
4. As an orgbrain workspace admin, open Connectors, choose Slack, click Connect and paste the bot token.
   Invite the bot to each channel with `/invite @orgbrain`. syncd backfills threads and polls every five minutes.
   Public threads are workspace-wide. Private threads are restricted to members matched by email to orgbrain
   accounts. Channels with no matches are skipped. Connecting replaces the old bot-indexed documents in this workspace.

## answering bot

1. Under "Basic Information", find "App-Level Tokens" and click "Generate Token and Scopes". Name it `socket`, add the
   scope `connections:write` and generate. The token starts with `xapp-`. That's `ORGBRAIN_SLACK_APP_TOKEN`.
2. In Slack, open your profile, click the three dots and choose "Copy member ID". Map it to a Redwood admin so you can
   approve memories in the demo.
3. For answering, put the same bot token and the app token in `.env`. The optional user map controls bot actions.
   Keep tokens out of commits, chats and screenshots.

   ```
   ORGBRAIN_SLACK_BOT_TOKEN=xoxb-...
   ORGBRAIN_SLACK_APP_TOKEN=xapp-...
   ORGBRAIN_SLACK_USERS={"U0123ABCD": "monica.patel"}
   ```

   Slack users that aren't in the map still get answers, but they're anonymous and can't approve or reject memories.

## running it

With the stack up and the demo loaded:

```
docker compose run --rm slack orgbrain-slack seed --dry-run
docker compose run --rm slack orgbrain-slack seed
docker compose --profile slack up -d slack
```

The seeder creates six channels (#incidents, #eng-runtime, #eng-releases, #eng-platform, #support, #customer-success) and posts 180 Redwood
threads under each speaker's name, which takes about half an hour. `orgbrain-slack unseed` deletes them again.

In a channel the bot searches only what everyone there may see: workspace-wide documents and, in a private channel,
that channel's own threads. It never uses the asker's Gmail, Drive or other private channels, even when they ask. Group
DMs count as channels. In a one-to-one DM it searches everything the person can see. Channel threads don't show up in
anyone's chat list in the web app.

The bot answers mentions and DMs with a status message it edits as it searches, then the answer with numbered sources.
Ask it to remember something and admins get Approve and Reject buttons. It joins conversations on its own
when it has something to add, under an hourly budget
(`ORGBRAIN_PROACTIVE_PER_HOUR`, default 20). Invite it to any other channel with `/invite @orgbrain`.

Free plans hide message history older than 90 days. The seeder posts fresh messages, so the demo isn't affected.

In the live smoke test a full answer took 18 to 107 s and the status message showed up within half a second.
