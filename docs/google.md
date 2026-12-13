# Connect Gmail and Google Drive

Use a signed-in workspace. Demo accounts use the bundled corpus. An administrator sets up one Google OAuth client for the installation. Each person then authorizes Gmail and Drive separately.

## Set up Google Cloud

1. Create or select a project in the [Google Cloud console](https://console.cloud.google.com/). In **APIs & Services → Library**, enable the Gmail API and the Google Drive API.
2. Open **Google Auth Platform**. Configure the consent screen with your app name, support email and developer contact. Choose **External** for the audience and leave the publishing status at **Testing**.
3. Under **Data Access**, add `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/drive.readonly`. Each connector requests only its own scope.
4. Under **Audience → Test users**, add each teammate's Google account, including your own. Google limits testing to 100 test users. These grants, including offline access, expire after seven days in testing. Use **reconnect** when prompted. See [Google's publishing status guide](https://support.google.com/cloud/answer/15549945?hl=en).
5. Under **Clients**, create a client of type **Web application**. Add both authorized redirect URIs for each address you use. Replace `https://brain.example.org` with the exact public origin from `ORGBRAIN_PUBLIC_URL`. Match the scheme, host, port and path, with no trailing slash.

```text
http://localhost:3000/api/oauth/callback/gmail
http://localhost:3000/api/oauth/callback/google_drive
https://brain.example.org/api/oauth/callback/gmail
https://brain.example.org/api/oauth/callback/google_drive
```

## Configure syncd

Put the client ID and secret in the installation's private `.env` alongside the existing syncd secrets. For a public installation also set `ORGBRAIN_PUBLIC_URL` to the HTTPS origin registered above.

```dotenv
SYNCD_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
SYNCD_GOOGLE_CLIENT_SECRET=your-client-secret
SYNCD_GMAIL_BACKFILL_DAYS=365
```

The backfill setting is optional. It sets the initial Gmail history window in days. Recreate syncd to pick up the new environment with `docker compose up -d --force-recreate syncd`. If you changed the public URL, recreate the API service with the same setting too.

## Connect an account

Open **Connectors → Google** and choose **connect** beside Gmail or Google Drive. Select the Google account you added as a test user. Google may show an unverified-app warning because your self-hosted client requests restricted read access and has not gone through public verification. Check the project, requested access and destination against your installation before consenting.

- Gmail uses **just me**. Only the connection owner can search its threads. Attachments are omitted.
- Drive's **just me** controls who manages the connection. File permissions still determine who can search each document. Anyone or domain grants make the document available workspace-wide. Other grants match users by email, including exact group email matches. Groups are never expanded.
- Admins can select **for the workspace** on Drive. Files in shared drives visible to the connected admin become searchable by the entire workspace.

Drive imports Docs, Slides, the first sheet of a spreadsheet as CSV (up to 200 KB), and text, Markdown and JSON files up to 2 MB. The connection shows a cumulative count of unsupported or oversized items skipped during sync. A file can count again if it changes.
