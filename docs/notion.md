# Notion

A workspace admin connects Notion from **Connectors** with an internal integration secret. No syncd environment variables are needed.

## Create the integration

1. Open [notion.so/profile/integrations](https://www.notion.so/profile/integrations) as a workspace owner and create a new **internal** integration for the workspace.
2. Under **Capabilities**, enable **Read content**. Orgbrain needs no insert, update or comment capabilities and no user email access.
3. Copy the **Internal Integration Secret**.

## Share pages with it

An internal integration sees only pages shared with it. Open a page or teamspace root page, choose **...** > **Connections** and add the integration. Sharing a page also shares every page and database under it. Pages that are not shared with the integration are not synced.

## Connect

On the Notion card choose **connect** and paste the secret. The account label is the workspace name.

Orgbrain imports every shared page, including database rows: page properties as `name: value` lines followed by the page text (headings, lists, to-dos, code, quotes, callouts, toggles and tables; images, files and embeds contribute only their captions). Text past 200 KiB per page is dropped. Every workspace member can search the synced pages; Notion permissions are not checked per reader.

It checks for edits every five minutes. Pages moved to the trash are removed. Once a week it lists every shared page again, asks Notion directly about any synced page missing from that list, and removes the ones Notion reports deleted, trashed or unshared, so a page you unshare disappears within a week. A page that Notion stops serving in the middle of a sync is skipped and recorded in `sync_errors`.

Notion allows about three requests per second per integration; a large workspace takes a while to import the first time. For a revoked secret, choose **reconnect**.
