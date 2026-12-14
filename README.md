# Raisely CLI

![Raisely logo](https://raisely-images.imgix.net/www/uploads/lockup-default-svg-d0b31f.svg?fit=max&w=300&auto=format&q=62)

The Raisely CLI is used to power local development of Raisely themes, syncing custom components, campaign styles, and campaign pages to your local machine.

For more about Raisely, see [https://raisely.com](https://raisely.com)

## Overview

The Raisely CLI allows for fast and easy development on the Raisely platform. The CLI allows you to connect a directory on your local computer to a Raisely account. With the CLI you can update campaign stylesheets, edit and create custom React components, and edit page layout JSON under `campaigns/<campaign-path>/pages/`.

The CLI is built on Node.js, so you'll need Node.js installed to use it.

For an intro and an explainer on local development in Raisely, read our [Raisely Developers Quickstart](https://developers.raisely.com/docs/developer-quickstart).

## Issues

For problems directly related to the CLI, [add an issue on GitHub](https://github.com/raisely/cli/issues/new).

For other issues, [submit a support ticket](mailto:support@raisely.com).

## Getting Started

1. Install the CLI globally: `npm install @raisely/cli -g`
2. Go into your working directory and run: `raisely init`

`raisely init` writes the v2 project layout:

```text
campaigns/
  <campaign-path>/
    pages/
      home.json
    stylesheets/
      main.scss
components/
  CustomHeader.js
```

## Commands

-   `raisely init` - start a new Raisely project and sync your campaigns
-   `raisely init --uuid <uuid>` - initialize directly against a specific campaign, skipping the picker
-   `raisely list` - list every campaign (Name, Uuid), sorted A-Z; prints a padded table in a terminal, TSV when stdout is piped (`raisely list | cut -f2`), and `--json` / `--tsv` force a format
-   `raisely login` - sign in with OAuth (opens your browser); stores access and refresh tokens in the OS keychain
-   `raisely logout` - revoke the current access token when possible and clear keychain storage for this org
-   `raisely update` - update local copies of styles, components, and pages from the API
-   `raisely update --force` - same as above without the confirmation prompt (for CI/scripts)
-   `raisely migrate` - migrate an existing repo from the legacy layout to the v2 layout
-   `raisely create [name]` - create a new custom component, optionally add the component name to the command (otherwise you will be asked for one)
-   `raisely start` - starts watching for and uploading validated changes to styles, components, and pages (with campaign versioning ON, page edits save to a per-session draft; with it OFF, page edits overwrite live immediately)
-   `raisely deploy` - deploy your local code to Raisely (styles, components, and pages); skips unchanged pages by default. With campaign versioning ON, page changes save to a reusable draft unless `--publish` is passed; with it OFF, changed pages overwrite live immediately
-   `raisely deploy --force` (`-f`) - deploy without asking for confirmation (for CI/scripts)
-   `raisely deploy --publish` - publish page drafts immediately when campaign versioning is ON
-   `raisely deploy --publish --confirm-stale` - publish drafts even if another version was published after the draft was created (resolves `409 stale_base` conflicts; requires `--publish`)
-   `raisely deploy --draft-name <name>` - set the reusable draft name when campaign versioning is ON (default: `"CLI deploy"`)
-   `raisely deploy --all-pages` - upload every local page even when unchanged
-   `raisely deploy --no-validate` - deploy without running pre-flight validation first
-   `raisely local` - work locally on a Raisely campaign without syncing changes up (previews local page JSON overrides from `campaigns/<campaign-path>/pages/` regardless of campaign versioning state; remote web drafts are not proxied)
-   `raisely local --uuid <uuid>` - open a specific campaign by UUID, skipping the picker
-   `raisely local --port <port>` - run the local development server on a custom port instead of `8015`
-   `raisely media list` - list all media assets for a campaign or organisation; falls back to the first campaign in `.raisely.json` when no flag is passed
-   `raisely media list --campaign <slug>` - list media for a specific campaign by path/slug
-   `raisely media list --organisation <uuid>` - list media for an organisation by UUID
-   `raisely media list --json` - output the media array as JSON instead of a table
-   `raisely media delete <uuid>` - delete a media asset by UUID (no confirmation prompt)
-   `raisely media upload <file-or-url>` - upload a local file or a public URL as a media asset; falls back to the first campaign in `.raisely.json` when no `--campaign` is passed
-   `raisely media upload <file-or-url> --campaign <slug>` - upload to a specific campaign
-   `raisely media upload <file-or-url> --organisation <uuid>` - upload to an organisation
-   `raisely media upload <file-or-url> --force` - skip the confirmation prompt (required for non-interactive/agent use)
-   `raisely media upload <file-or-url> --json` - skip the confirmation prompt and output the result as JSON

### Campaign versioning

How `raisely deploy` and `raisely start` handle pages depends on your organisation's campaign versioning setting.

#### Campaign versioning ON

-   **`raisely deploy`** saves changed page bodies to a reusable draft (default `"CLI deploy"`, override with `--draft-name <name>`) and updates changed page metadata directly. Live pages are not updated unless you pass `--publish`.
-   **`raisely deploy --publish`** publishes each created, updated, or matching open draft immediately. If another version was published after the draft was created, the API returns a `409 stale_base` conflict and the CLI exits with code `1`. Re-run with `raisely deploy --publish --confirm-stale` to publish anyway.
-   **Page `status` changes:** Local `status` changes to `"DRAFT"` are not applied via the CLI. Unpublishing a live page is not supported from the CLI when campaign versioning is ON; unpublish it in the Raisely editor instead. If a page has local status `"PUBLISHED"` while remote is `"DRAFT"`, edits save to a draft and the page stays offline until published in the Raisely editor or with `--publish`.
-   **`raisely start`** detects campaign versioning on startup and saves watched page edits to a per-session draft (for example `"CLI session 2026-12-13"`) without publishing live. If the session draft is published or deleted externally, the next save creates a new draft; if another editor modifies the same draft (`409` conflict), the CLI skips that save to avoid overwriting their edits.

#### Campaign versioning OFF (classic mode)

-   **`raisely deploy`** overwrites changed pages live immediately with no version history. Unchanged pages are skipped unless you pass `--all-pages`. Passing `--draft-name` or `--publish` prints a notice and is not needed.
-   **`raisely start`** overwrites the live page immediately on each edit with no version history.

#### Exit codes (`raisely deploy`)

-   Exits `0` only when validation, styles, components, and all page uploads/publishes succeed.
-   Exits `1` if validation fails, styles fail, or any component or page fails to upload or publish (including `409 stale_base` conflicts or passing `--confirm-stale` without `--publish`).

#### Local preview (`raisely local`)

`raisely local` proxies your live campaign and injects local styles, components, and page JSON overrides from `campaigns/<campaign-path>/pages/` regardless of whether campaign versioning is ON or OFF. Remote web drafts are not proxied.

### Custom public host (`raisely local`)

By default, `raisely local` proxies to `https://{campaign.path}.raisely.com`. If the site people visit is on another host (for example `https://{campaign.path}.raiselysite.com`), add `**proxyUrl**` to `.raisely.json` with the bare domain (no campaign subdomain):

```json
{
	"proxyUrl": "https://raiselysite.com"
}
```

The CLI turns that into `https://{campaign.path}.raiselysite.com` so the proxy matches production.

## Authentication

Interactive use relies on **OAuth 2.0 with PKCE** against `https://api.raisely.com/v1/oauth/authorize` and `/v1/oauth/token` (or your `RAISELY_API_URL` host for staging, for example `https://api.raisely.io`).

1. Register a **NATIVE** app in Raisely admin (Settings → Apps), add loopback redirect URIs such as `http://127.0.0.1:8765/callback` (and 8766, 8767), and note the app `client_id` (UUID).
2. Set `**RAISELY_OAUTH_CLIENT_ID`\*\* to that UUID before running `raisely login` or `raisely init`. The CLI ships with a placeholder `client_id` until you replace it in the package.
3. Optional: `**RAISELY_OAUTH_SCOPES**` overrides the default scopes (`campaigns:read campaigns:update pages:read`).

Tokens are stored in the OS keychain under service `@raisely/cli`, with account name `{api_host}:{organisation_uuid}` (for example `api.raisely.com:aaaaaaaa-...`). The file `~/.raisely/session.json` records the last successful login’s host and organisation so commands work before `.raisely.json` exists.

**Credential resolution order** for API calls:

1. `RAISELY_TOKEN` (personal access token / campaign key), if set
2. Keychain session for the current API host + `organisationUuid` (from `.raisely.json` or the session pointer)
3. Legacy `token` field in `.raisely.json`

## CI/CD Usage

Raisely CLI supports usage in a CI/CD environment for auto-deployment of styles, components, and pages.

Raisely CLI supports the following environment variables:

-   `RAISELY_TOKEN` – your API secret key (overrides keychain and `.raisely.json` token)
-   `RAISELY_CAMPAIGNS` - a comma-separated list of campaign uuids to sync (so you can be selective)
-   `RAISELY_OAUTH_CLIENT_ID` - OAuth NATIVE app client id (required for `raisely login` until a built-in id ships)
-   `RAISELY_OAUTH_SCOPES` - optional space-separated OAuth scopes
-   `RAISELY_API_URL` - API base URL (default `https://api.raisely.com`)

_Note: All components are always synced, when they're present in the directory your syncing_

With these environment variables set, run `raisely deploy --force` (or `raisely deploy --force --publish` when campaign versioning is ON and you want page drafts published live). With campaign versioning ON, page changes save to a reusable draft unless `--publish` is passed; with campaign versioning OFF, changed pages overwrite live immediately with no version history. The command exits with code `1` if validation, styles, components, or any page fails.

## Developing

Contributions are welcome. The project is built with `commander`, `inquirer` and `ora` with a basic module structure.
