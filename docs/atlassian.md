# Jira and Confluence

A workspace admin connects both products of one Atlassian Cloud site from **Connectors** with a single API token. No syncd environment variables are needed. Server and Data Center are not supported.

## Create a token

1. Sign in at [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens) with the account orgbrain should read as and open **Security > API tokens**.
2. Choose **Create API token**, the one without scopes. Tokens with scopes only work through a different Atlassian host and are rejected here.
3. Pick an expiry date, and copy the token; Atlassian shows it once. When it expires, create a new one and choose **reconnect**.

The token sees whatever that account sees, and everything synced becomes visible to the whole workspace. Jira and Confluence permissions, issue security levels and restricted comments are not checked per reader. Use an account whose access matches what every workspace member may search.

## Connect

On the jira and confluence card choose **connect** and enter:

- the site URL, `https://<name>.atlassian.net`
- the email of the account that owns the token
- the API token

The account label is the site. The card shows which products are enabled. If the account can't open Jira or Confluence that product is left out with a note; grant access and choose **reconnect** to add it. A connection stays with its site, so connect a second site separately.

## What is synced

- Issues: type, status, priority, labels, assignee, reporter and project, then the description and comments in order.
- Confluence pages and blog posts: the space name, then the text with headings, lists, tables and code. Images and attachments are left out, and so are macros, except for text written inside them. Text past 200 KiB per page is dropped.

Updates arrive every five minutes. An issue that moves to another project changes its key, and the document under the old key is removed. Once a week orgbrain lists everything again, asks Atlassian about each synced item missing from that list, and removes the ones that are deleted, trashed or no longer visible to the account. A trashed page usually disappears at that point, because Confluence search stops returning it.

Items Atlassian refuses to serve are skipped and recorded in `sync_errors`. Requests are limited to five per second per site and account, and syncd pauses for as long as Atlassian asks when it is rate limited.
