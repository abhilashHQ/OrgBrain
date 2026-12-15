# Linear

A workspace admin connects Linear from **Connectors** with a personal API key. No syncd environment variables are needed.

## Create a key

1. In Linear open **Settings > Security & access**.
2. Under **Personal API keys** create a key. If Linear offers scopes, choose read-only access. Limit it to the teams you want searchable if Linear offers team access.
3. Copy the key; Linear shows it once.

The key acts as you: orgbrain sees exactly the teams, issues, projects and documents you can see. Use an account whose access matches what the whole workspace may search.

## Connect

On the Linear card choose **connect** and paste the key. The account label is the Linear organization name.

Orgbrain imports issues (state, priority, labels, assignee, project and team, then the description and comments in order), projects (status, lead, description, content and project updates) and documents. Every workspace member can search them; Linear permissions are not checked per reader.

It checks for updates every five minutes. Archived or trashed items are removed, and a weekly relisting asks Linear about anything it no longer lists and removes what was deleted outright. Linear allows a key about 2,500 requests and 3,000,000 complexity points an hour, shared by every key of the same user; syncd pauses until the window resets when either runs out. For a revoked key, choose **reconnect**.
