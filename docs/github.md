# GitHub

Apply migration `0011` before starting the updated syncd. A workspace admin can connect GitHub from **Connectors**. Choose either device authorization or a personal access token (PAT).

## Device authorization

1. In GitHub, open **Settings > Developer settings > OAuth Apps > New OAuth App**.
2. Enter an application name, set the homepage to `http://localhost:3000` and the authorization callback URL to `http://localhost:3000`. GitHub requires a callback URL even though device flow leaves it unused.
3. Register the app, enable **Device Flow** and save.
4. Put `SYNCD_GITHUB_CLIENT_ID=<client id>` in the deployment's `.env` and recreate syncd with the updated environment. No client secret is required.
5. On the GitHub card, connect with device code. Open the verification link, enter the code and approve the app.

The OAuth scopes are `repo read:org`. The `repo` scope grants broad access including writes. Orgbrain only reads GitHub data. For narrower access, use a fine-grained PAT.

## Personal access token

The PAT option is available even when the OAuth app is configured. With no client ID it is the only option.

Create a fine-grained PAT for the desired repositories. Grant read access to **Contents**, **Issues**, **Pull requests**, **Discussions** and **Metadata**. For a classic PAT use `repo` and `read:org`. Complete any organization approval GitHub requires. Choose **github with personal access token** and paste the token into the secret field.

## Select what to share

Under the connected login, choose **pick repos**, search for repositories, check each `owner/name` and save. Every workspace member can search the selected content, including private repo content. GitHub permissions are not checked per reader. A new connection syncs nothing until you save a selection.

Orgbrain imports issues, pull requests, comments, review comments, accessible discussions, root READMEs and Markdown at the root or under `docs/` (up to 200 KiB per file). It checks for changes every five minutes and revisits history weekly. GitHub rate limits can delay a run. Discussions are skipped when GitHub GraphQL access is unavailable.

Uncheck a repo and save to remove its documents on the next sync. Saving an empty selection removes all synced repos. If GitHub returns 404 for a repository, syncd removes it and records the reason in `sync_errors`. Restore access and select it again to resume. For a revoked or expired token, choose **reconnect**.
