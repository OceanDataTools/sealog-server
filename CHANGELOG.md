# Change Log

All notable changes to this project will be documented in this file.

## 2.8.1 (2027-01-02)

### Features

* The roles of self-registered users can be set with `SEALOG_SERVER_REGISTERING_USER_ROLES`, e.g. to just `event_watcher` on a view-only server. The default is still `event_watcher` and `event_logger`

### Changed

* The `guest` user of a new install, and of the demos, can only view. It has no password, and could add, edit and delete events
* Dependencies updated for security alerts: `js-yaml` 4.4.1, and the development tools `cross-spawn`, `minimatch` and `nodemon`. Also `nodemailer` 10.6.11, and `pylint`, `pymongo`, `PyYAML` and `urllib3` for the Python scripts. The remaining alerts for `mongodb` need its version 7, a major update planned for later. They concern `mongodb+srv://` addresses and OIDC logins, which Sealog's default setup doesn't use

### Upgrade Notes

* **Check the `guest` user's roles**, above all on servers that can be reached from the internet. Upgrading doesn't change existing users, and until now `guest` was created with `event_manager` and `event_logger`. Unless people log events as `guest`, leave it only `event_watcher`. The web clients' `SEALOG_DISABLE_EVENT_LOGGING` only hides the logging pages; the server still accepts events from users whose roles allow them. See "Set up a view-only server" in `INSTALL.md` and [the security advisory](https://github.com/OceanDataTools/sealog-server/security/advisories/GHSA-4h3r-r7mg-87gx)
* To use `SEALOG_SERVER_REGISTERING_USER_ROLES`, copy the `registeringUserRoles` line from `config/server_settings.js.dist` to `config/server_settings.js`

## 2.8.0 (2027-01-02)

**This release fixes serious security problems. Upgrade as soon as you can**, and update `config/manifest.js` and the web clients with it: see the upgrade notes below and [the security advisory](https://github.com/OceanDataTools/sealog-server/security/advisories/GHSA-9gr6-mp37-q3m6). It includes the fixes of 2.7.1.

### Features

* Conventions, kept in the database and changed by admins through the new `/conventions` routes (#276):
  * New cruises and lowerings can be given IDs from a sequence. `GET /conventions/{cruise_id|lowering_id}/next` suggests the next one, and the number is taken when the record is saved. Lowerings can be numbered across all cruises or per cruise
  * Cruise and lowering IDs, and text options of event templates (`event_option_pattern`), can have a pattern with a hint and an example. Clients warn about values that don't match it; the server saves them all the same

### Changed

* Dependencies updated for security alerts: `ws` 8.23.4, `mongodb` 6.22.0, `axios` 1.23.0 and `semver`

### Fixes

* `PATCH /event_aux_data/{id}` saves the submitted values. A value whose `data_name` was already in the record kept its old value and unit. Values keep their stored order, and repeated names (e.g. the source/filename pairs of file attachments) are matched in order. Leaving out `event_id` no longer detaches the record from its event (#260)
* Hidden cruises and lowerings, and their events, exports and aux data by cruise or lowering, are refused to non-admins by ID, as they already were in lists. With `useAccessControl` on, users on the record's access list have access on every one of these routes; `/events/bycruise/{id}/count` and `/event_exports/bylowering/{id}` refused them (#257)
* With `useAccessControl` on, `/cruises/bylowering`, `/cruises/byevent`, `/lowerings/byevent` and `/lowerings/bycruise` return records that aren't hidden to non-admins (#259)
* With `useAccessControl` on, only admins and users on its access list can change a hidden cruise or lowering's access list (`PATCH /cruises/{id}/permissions`, `PATCH /lowerings/{id}/permissions`); any cruise manager could add themselves by ID (#262)
* `GET /lowerings` and `GET /lowerings/bycruise/{id}` accept the `hidden` parameter, like `GET /cruises`; it was refused with a `400` (#263)
* Hiding or un-hiding a cruise, or changing its access list, with `PATCH /cruises/{id}` does the same to the lowerings within its dates; only the cruise changed. Lowerings the user may not access are left alone (#267)
* `PATCH /cruises/{id}/permissions` changes the access lists of the cruise's lowerings only where the user may access them. A cruise manager could add themselves to a hidden lowering's list through a cruise covering its dates (#265)
* With `useAccessControl` off, the cruise and lowering permissions routes return `404` as intended; they changed the access lists (#266)
* Cruise managers can edit only a cruise's name, location, description, files, tags and participants, and a lowering's location, description, files and tags, as the clients' forms intend. The server let them change every field; the others, such as IDs, dates, hidden status, milestones and stats, are now refused with a `403`
* Cruise managers can edit only the cruise in progress and the lowerings within its dates, and upload and delete only their files, as in the clients. The server let them edit any cruise or lowering they could see
* The `power_logger` role can log events, and gets the admin-only event templates to log them with (not disabled ones), without being able to edit any template. It granted nothing
* Admin-only event templates are listed only for admins and power loggers; cruise and template managers got them too. Only admins can create or edit system templates, including admin-only ones, as in the clients; the server already limited deleting them
* Events during a hidden cruise or lowering, their exports and their aux data are left out of every list and count, and refused by ID, unless the user is an admin or, with `useAccessControl` on, is on the access list of each hidden cruise and lowering in progress at the event's time. Only the routes by cruise or lowering checked, and only that record (#258)
* Live updates (websockets) for events, aux data, cruises and lowerings follow the same access rules; they were sent to every client (#258)
* Websocket connections need a login, with the same token as the API; the one clients sent was never checked, so anyone who could reach the server got live updates
* The server no longer goes down when the cruise or lowering export script can't be started, e.g. because there is no `venv` folder. The export's output says what went wrong, and the next export can run (#278)
* Hiding a cruise, or changing its access list, includes a lowering that ends at the same moment as the cruise (#277)

### Upgrade Notes

* With `useAccessControl` off, only admins can edit a hidden cruise or lowering, including un-hiding it; cruise managers could do so by ID (#257)
* Lowerings of cruises hidden before this version may still be visible: hide them, or un-hide the cruise and hide it again. Un-hiding a cruise un-hides every lowering within its dates that the user may access, including any hidden separately (#267)
* Changing IDs, dates, milestones, stats, access lists or any other admin-only field of a cruise or lowering needs an admin's token. So does changing a cruise that isn't in progress, or its lowerings. Check scripts that use a cruise manager's. See `docs/user-roles.md`
* Refresh `config/manifest.js` from `config/manifest.js.dist` (or copy its `@hapi/nes` and `conventions` entries). Without it websocket logins aren't checked, and nobody, admins included, gets live updates for hidden cruises and lowerings, or for events during them (#258)
* Update the web clients along with the server. Earlier versions connect to websockets without a login, so they get no live updates from this one. Scripts that use websockets must send a valid token when they connect, as the ones in `misc` do
* Users logging events during a hidden cruise or lowering no longer see them, their own included, unless they are on its access list with `useAccessControl` on. The same goes for scripts: ones that add aux data to events, such as framegrabs, need an admin's token or that of a user on the access list to keep working during a hidden cruise (#258)
* The patterns and placeholders for cruise and lowering IDs in the web clients' `.env` keep working until an admin sets a pattern, example or sequence in the client. To set them when the server first starts with this version, use the new `SEALOG_SERVER_CRUISE_ID_*` and `SEALOG_SERVER_LOWERING_ID_*` settings (see `.env.dist`; they need the new `config/server_settings.js.dist`)

## 2.7.1 (2027-01-02)

**This release fixes serious security problems. Upgrade as soon as you can.** It changes nothing else, and needs no changes to the configuration or the web clients. See [the security advisory](https://github.com/OceanDataTools/sealog-server/security/advisories/GHSA-p7w8-p76r-632g).

### Fixes

* Only admins can create or edit admins, or give and take roles other than `cruise_manager`, `template_manager` and `event_logger`. Cruise managers could create admins and set their passwords, and any user could give themselves any role but `admin`
* File routes, and the files attached when a cruise or lowering is updated, are limited to their own folders. A request could name a path outside them, letting users who can log events delete other files on the server, and cruise managers delete folders or move files into a cruise (#271)

### Upgrade Notes

* Check for admins, cruise managers and roles you don't recognize, as upgrading doesn't undo earlier changes. The security advisory covers what to do if you find any
* Cruise managers can still create users, reset passwords, and add and remove the `cruise_manager`, `template_manager` and `event_logger` roles. They can no longer delete, disable or rename users, or give or take other roles; a user's other roles are kept when they edit them. The web clients still show those choices to cruise managers, and the server refuses them

## 2.7.0 (2026-11-29)

### Features

* CSV exports can put chosen columns first: list them in the `csvColumnOrder` server setting (env `SEALOG_SERVER_CSV_COLUMN_ORDER`, comma-separated). An option brings its notation and sequence columns, an aux data value its `_value` and `_uom` columns, and `*` stands for any text, e.g. `vehicleRealtimeNavData.*`. Unlisted columns keep their order, and the default (empty) leaves exports unchanged (#229, #234)
* CSV exports can leave columns out: list them in the `csvColumnExclude` server setting (env `SEALOG_SERVER_CSV_COLUMN_EXCLUDE`), matched like `csvColumnOrder` entries, e.g. `*_uom` for every aux data unit column or `event_option.*.notation` for every vocabulary notation column. The fixed columns can be left out too (#234)
* Vehicle demo: the demo site's current templates, lowering-scoped sample and marker ID sequences, a `SAMPLLOC` local vocabulary and L22 term visibility, and a cruise and lowering in progress (restarted on each reset). The S0492 dive's events are converted to the current templates (#226, #227, #228)
* Vessel demo: the FKt230303 cruise's events are converted to the current templates, with CTD cast, tow-yo and AUV dive IDs, vocabulary notations and the ship's sonar and POSMV L22 terms (shown in the demo's L22 list and offered by the sonar templates). The USBL template gains Spar Deployed and Spar Recovered actions (#238)

### Changed

* Refreshing, importing or deleting vocabularies finds the terms events record by an anchored prefix per vocabulary, a range of the notation index, instead of scanning every event's notations. Events can no longer send one option notations from more than one vocabulary (`400`); the server never recorded such options itself (#184)
* Docker: `.env` is no longer copied into the image. A new `.dockerignore` also leaves out the host's `node_modules`, `venv`, `.git` and `sealog-files`. `docker-compose.yml.dist` passes `.env` to the container with an optional `env_file`, so every `.env.dist` setting reaches the server, including the vocabulary, database name and mail settings it didn't list; changing one needs a restart, not a rebuild (#230)
* `nodemon`, used only by `npm run start-devel`, is a development dependency (#239)

### Fixes

* A checkbox option's vocabulary notations are recorded in the order of its values, so each lines up with its value; they followed the template's term order, which differed when values were sent in another order (#236)

### Upgrade Notes

* An option whose notations mix vocabularies (only possible by sending notations through the API before this version) is found by its first notation's vocabulary only. A term recorded later in such an option could be deleted rather than deprecated when its vocabulary is refreshed or deleted (#184)
* Add `csvColumnOrder` and `csvColumnExclude` to an existing `config/server_settings.js` to use them (see `server_settings.js.dist`); without them, exports are unchanged
* Docker installs with a `docker-compose.yml` copied from an earlier `docker-compose.yml.dist`: add its `env_file` block (needs Docker Compose 2.24+) and copy `.dockerignore` before rebuilding. Settings that are only in `.env`, such as the vocabulary settings, otherwise no longer reach the server once the image stops containing `.env`

## 2.6.0 (2026-11-29)

### Features

* Sequence options can pick their sequence by condition (`event_option_sequences`: `[{ sequence, when }]`). The first entry whose conditions the event's values meet is used, else `event_option_sequence`, else the option gets no ID; e.g. a Cast ID numbered from `ctd_cast` for profiles and `tow-yo` for tow-yos. Current IDs and duplicate checks count an ID only under the sequence it was picked from (#203)
* Text option defaults can hold placeholders, filled in when the event is saved: a sequence's ID (`{seq:name}`), the cruise or lowering covering the event (`{cruise_id}`, `{lowering_id}`) and the event's UTC date (`{yyyy}` `{yy}` `{mm}` `{dd}` `{doy}`), with text around them, e.g. `{seq:ctd_cast}.hex` or `{cruise_id}_XBT_{yyyy}{mm}{dd}.edf`. `{seq:name}` takes the ID the event's own sequence option was given, else the sequence's current ID. An option whose placeholder has no value (no ID yet, no cruise) is left out and the event still saves. Templates may use placeholders only in text and static text options, and only name sequences that exist (#199, #201)
* Static text options can pick their value by condition (`event_option_static_values`: `[{ value, when }]`, or `[{ term, when }]` for vocabulary-backed static text) (#211), and can hold the same placeholders, e.g. a read-only current cast ID (#213)
* Events record the template they were logged from (`event_template_id`, sent by clients on `POST`/`PATCH /events`). Sequence IDs, placeholders and vocabulary notations follow that template instead of any template with the same `event_value` and option names, which couldn't be told apart (e.g. the vessel demo's CTD Status and CTD Problem, where a static `{seq:ctd_cast}` was saved unfilled). Each sequence ID records the sequence it came from (`event_option_sequence`), and the current-ID and duplicate checks use it, so changing a template's `event_value`, option names or conditions mid-cruise no longer hides earlier IDs (#216)
* `template_refs=true` on the event and event export `GET` routes includes `event_template_id` and `event_option_sequence` (CSV: `event_template_id` and `event_option.<name>.sequence` columns), e.g. for a full backup, and such an export can be `POST`ed back. The `misc/python_sealog` event and event export getters take `template_refs`, and `db_import_utils` imports both fields (#216, #219)
* Vessel demo: templates using the seeded vocabularies, CTD cast, tow-yo, AUV dive and XBT cast sequences, a cruise in progress (restarted on each reset), and the demo site's current templates and L22 term visibility (#193, #195, #197, #214)

### Changed

* Editing an event no longer gives an ID to a sequence option the stored event didn't have (e.g. one added to the template later), unless one is typed. A client's first step, an event created without options and then updated with them, still gets its IDs (#216)
* Saving an event loads its templates once, and the cruise and lowering covering it once, instead of per lookup; shared helpers moved to `lib/utils.js` (#218)
* Placeholders are filled in only where a template put them (a text option's default, a static text value). Text a logger types is kept as typed, braces included, instead of being filled in or dropped when a placeholder can't be filled (#222)

### Upgrade Notes

* sealog-client-vessel 2.6.0 sends `event_template_id`, which a 2.5.0 server rejects (`400`). Upgrade the server first, or both together
* The optional Python tools in `misc/` still require Python 3.11+, now also for python-dateutil 4; CI checks them on 3.11 (#208, #223)
* Event responses, exports and websocket messages are unchanged unless `template_refs=true` is passed, so existing clients and the `sealog_*_data_export` scripts keep their output format
* Events logged before the upgrade have no `event_template_id` or `event_option_sequence`; they're matched to templates by `event_value` and option names, as before
* A new `events` index (`event_options.event_option_sequence` with `event_option_value`) is built in the background on existing databases

### Fixes

* A sequence option hidden by its template's visibility rule no longer takes an ID (#189)
* Vocabulary labels containing `,` or `;` (44 and 14 of the bundled L22 labels, e.g. `N200 - Kemp et al. (1929); Marr (1938)`) work as checkbox defaults, map to their notations and meet conditions. Stored formats are unchanged (#217)
* An edit that brings a hidden sequence option into view (or gives it a sequence by condition) gives it an ID again, as in 2.5.0 (#222)
* Editing an event stored without `event_options` no longer fails with a `503` (#222)
* Empty `event_option_sequences`, `event_option_sequence_new_when` and `event_option_static_values` lists are ignored on options of any type instead of rejected (#222)
* Conditions split checkbox values against the option's own values too, so a ticked label containing `; X` no longer meets a condition on `X` (#222)
* Dependencies updated: Dependabot alerts (#191), pymongo 4.20.1 and pyyaml 6.0.4 (#207), python-dateutil 4 (#208), lint-staged 17 (#209)

## 2.5.0 (2026-11-26)

### Features

* Controlled vocabularies from the NERC Vocabulary Server (NVS). The server caches NVS collections (`EL1`, `EL2`, `L05`, `L06`, `L22` by default, loaded from a bundled seed on first start) and serves them under `/vocabularies`. Admins can refresh them from NVS, export and import bundles, pull vocabularies from allow-listed URLs, and create local vocabularies with editable terms. Each install can hide the terms it doesn't use (#154, #159, #160)
* Event template options (dropdown, radio buttons, checkboxes, static text) can take their values from a vocabulary (`event_option_vocab`), optionally limited to listed terms. The values are filled in when templates are returned, so they follow the vocabulary. Templates that use a changed vocabulary are re-sent over the websocket (#153, #163, #164)
* Events record each vocabulary-backed value's term ID in `event_option_notation`, filled in from the event's template when a client doesn't send it, and checked against the installed vocabularies when it does. The IDs are included in event exports, with an `event_option.<name>.notation` CSV column (#166, #169, #175)
* Terms recorded on events are kept, marked deprecated, instead of being deleted by a refresh, an import, a local term deletion or a vocabulary deletion, so those events' IDs still resolve (#159, #171)
* The bundled NVS vocabularies are loaded whenever the `vocabularies` collection is empty at startup, so a failed first load is retried (#186)
* ID sequences (e.g. sample IDs). Admins define sequences under `/sequences`: a format combining `{cruise_id}`, `{lowering_id}`, UTC date parts, fixed text and a padded counter (`{n:03}`), numbered globally, per cruise or per lowering (per-cruise and per-lowering formats must include `{cruise_id}` or `{lowering_id}`). A `sequence` event template option gets the next ID when the event is saved, taken atomically so concurrent loggers never share one. Hand-typed IDs are kept: one already on another event is rejected (409), and one in the format moves the counter past it. Admins can see and set each counter's next number, preview the next ID, and export or import definitions (#177, #186)
* Sequence options can reuse the current ID until conditions on other options are met (`event_option_sequence_new_when`). For example, a CTD cast ID is taken at deployment/start and carried by the cast's later events; a back-dated event gets the cast in progress at its time. `/sequences/{name}/current` previews the reused ID (#179)
* Template errors name the missing vocabulary or terms, e.g. `Option "Taxon" takes its values from vocabulary P01, which isn't installed on this server` (#173)
* `event_button_color` can be cleared back to the client's default with an empty string (#167)

### Upgrade Notes

* Refresh `config/manifest.js` from `config/manifest.js.dist` (or add its new `routes/api/v1/vocabularies`, `routes/api/v1/sequences` and `plugins/db_vocabularies` entries). Without them the vocabulary and sequence routes return `404`
* New optional settings in `config/server_settings.js.dist` and `.env.dist`: `SEALOG_SERVER_VOCABULARY_COLLECTIONS`, `SEALOG_SERVER_NVS_URL`, `SEALOG_SERVER_LOCAL_VOCABULARY_PREFIX` (default `CV`) and `SEALOG_SERVER_VOCABULARY_SOURCE_HOSTS` (empty by default, which disables pulling vocabularies by URL). An existing `config/server_settings.js` without them uses the defaults
* On first start the server creates the `vocabularies`, `vocabulary_terms`, `sequences` and `sequence_counters` collections and loads the bundled NVS vocabularies. It also adds indexes on `events` (`event_options.event_option_notation`, and `event_options.event_option_name` with `event_option_value`), built in the background on existing databases
* API clients that send `event_option_notation` with events must send terms installed on the server, or the request is rejected (`400`)
* The vocabulary and sequence screens need sealog-client-vessel 2.5.0. Older clients keep working

### Fixes

* CORIOLIX aux data inserter (`misc/`): live mode works on Python 3.14+, CORIOLIX outages no longer drop the websocket or abort backfills, and the gte/lte modify tests read the right keys. Adds `-k`/`--insecure` and a startup check that the CORIOLIX API is reachable (#143); the meteorological example config uses sensor `metsta146581` (#144)

### Chores

* Collection indexes are checked on every startup with a shared helper, not only when a collection is created (#152)
* `npm run build-vocabulary-seed` rebuilds the bundled NVS vocabulary seed

## 2.4.9 (2026-10-27)

### Features

* Added an `allowFutureEvents` server setting (also settable via `SEALOG_SERVER_ALLOW_FUTURE_EVENTS`) that controls whether events can be created or updated with a timestamp later than the current server time. Defaults to `false` (#125)

### Upgrade Notes

* Future-dated events are now rejected by default: `POST /events` and `PATCH /events/{id}` return `400` when `ts` is more than 5 seconds ahead of the server clock. An existing `config/server_settings.js` without the new `allowFutureEvents` key behaves as `false`. Set it to `true` (or set `SEALOG_SERVER_ALLOW_FUTURE_EVENTS=true`) to keep the previous behavior. Edits that don't change an event's `ts` are unaffected
* The optional Python tools in `misc/` now require Python 3.11+ (previously 3.9+), because `websockets` 17 requires it. On systems whose default `python3` is older (e.g. Ubuntu 22.04, RHEL/Rocky/Alma 8 and 9), install `python3.11` and recreate the virtual environment with `python3.11 -m venv ./venv`; see `INSTALL.md`. The Node server itself is unaffected

### Chores

* Added a GitHub Actions workflow that publishes a GitHub Release from the matching `CHANGELOG.md` section when a version tag is pushed (#115)
* Resolved npm security advisories in `handlebars` (critical), `shell-quote` (critical), `follow-redirects` (high), and `joi` (moderate)
* Updated dependencies (`@hapi/hapi`, `@hapi/inert`, `@hapi/nes`, `nodemailer`, `pino-pretty`, `prettier`)
* Updated Python requirements (`flake8`, `pylint`, `pymongo`, `pytz`, `websockets`)

## 2.4.8 (2026-10-05)

### Features

* Added a `.env.dist` template documenting every deployment environment variable; `npm start` (and the other `start-*` scripts), the Docker image, and `docker-compose.yml.dist` now load a `.env` file automatically if present (#92)
* `docker-compose.yml.dist` now stores uploaded files in a `sealog_files` named volume instead of a `/opt/sealog-server/sealog-files` host bind mount, so `docker compose up` works on a fresh checkout without pre-creating directories or configuring Docker Desktop file sharing (#93)

### Upgrade Notes

* The `start*` npm scripts and `Dockerfile.dist` now pass `--env-file-if-exists` to Node, which requires Node.js 22.9+ (or a recent Node.js 20 release); older versions fail at startup with `bad option`
* Existing Docker deployments that re-copy `docker-compose.yml.dist` will switch from the host bind mount to the new named volume. Either keep the bind mount (see the inline comments in the template) or copy existing files into the volume before switching
* `docker-compose.yml.dist` now requires `SEALOG_SERVER_SECRET` to be set via `.env` or the shell environment, replacing the old `<SECRET_TOKEN>` placeholder

### Chores

* Added a GitHub Actions workflow that runs `eslint`, `flake8`/`pylint` on `misc/`, and the test suite against MongoDB on every push and PR (#95, #97)
* The Docker CI workflow now checks that the server actually responds, uses the built-in `docker compose` v2, and runs on current action versions (#99, #100, #101)
* Added a Dependabot config for weekly npm, pip, and GitHub Actions version updates (#102)
* Husky now runs `lint-staged` on pre-commit and the test suite on pre-push, instead of both on every commit (#96)
* Resolved the `brace-expansion` high-severity npm advisory via `npm audit fix`
* Updated dependencies (`nodemailer`)
* Updated Python requirements (`urllib3`)

## 2.4.7 (2026-09-03)

### Features

* `senderAddress`, `notificationEmailAddresses`, `disableRegisteringUsers`, and `reCaptchaSecret` can now optionally be set via environment variables instead of editing `config/email_settings.js`/`config/server_settings.js` directly (#90, #91)
* Wired up native Gmail OAuth2 email integration, auto-enabled via `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN`, replacing dead example code that referenced an unused `googleapis` dependency

### Bug Fixes

* Fixed `SEALOG_SERVER_USE_ACCESS_CONTROL` being parsed with a truthy `||` fallback, where a literal `false` string was always treated as enabled (#77)
* Removed a dead code path in `GET /event_templates` that referenced `query` before it was declared (#78)
* Fixed the `misc/filecrop_utility.py` file-crop utility hanging on empty/blank files and misparsing each source file's header row as data (#79)
* `event_aux_data` PATCH and DELETE (and POST's upsert paths) now publish `updateEventAuxData`/`deleteEventAuxData` websocket events, so other connected clients see attachment updates and deletions live instead of only on refresh (#80)
* Fixed free-space byte/percentage updates breaking under the MongoDB 6 Node driver's `findOneAndUpdate` return shape (#81)
* Fixed lowering and cruise timestamp validation incorrectly rejecting valid combined start/stop updates whose range had shifted relative to the stored one (#82, #89)

### Chores

* Resolved 3 high-severity npm advisories (`brace-expansion`, `browserslist`, `js-yaml`) via `npm audit fix`
* Updated dependencies (`axios`, `joi`, `@json2csv/node`, `nodemailer`)
* Updated Python requirements (`pytz`)

## 2.4.6 (2026-07-25)

### Features

* Added support for the `fulltext` query parameter to the `event_aux_data` routes, matching the existing `events` and `event_exports` behavior

### Chores

* Updated dependencies (`@hapi/hapi`, `@json2csv/node`, `prettier`)
* Updated Python requirements (`influxdb-client`, `jsonschema`, `jsonschema-specifications`, `pymongo`, `pytz`, `PyYAML`)

## 2.4.5 (2026-07-14)

### Features

* Added an optional `event_button_color` field to the event template validation schemas

### Chores

* Updated dependencies (`@hapi/inert`, `axios`, `joi`, `tmp`, `prettier`)

## 2.4.4 (2026-07-05)

### Bug Fixes

* Fixed a race condition in email transporter initialization and added a guard against calling `sendMail` before the transport is ready
* Resolved dependency vulnerabilities flagged by Dependabot

## 2.4.3 (2026-05-21)

### Features

* Event image uploads are now prefixed with the `event_id` to avoid filename collisions; raised max upload size to 256MB
* Refactored the data exporters to a class-based structure
* Updated the CORIOLIX aux data inserter to work with its new REST API

### Bug Fixes

* Reset the development database on test environment startup and fixed `NODE_ENV` handling in the test script

### Chores

* Converted `nodemailer-mj-transport` checks into proper unit tests
* Fixed test infrastructure and outstanding lint issues
* Enhanced misc Python helper scripts
* Bumped `@hapi/hapi`, `@hapi/inert`, `axios`, and `nodemailer` dependencies

## 2.4.2 (2026-04-09)

### Features

* Users can now log in with their email address in addition to their username
* Added event option visibility control, including a new `event_option_visibility` field on the event template schema
* Updated `cruise_create` script to take advantage of OpenVDM 2.11

### Chores

* Ported unit tests from the `dev_2.5` branch and updated Hapi/MongoDB dependencies, fixing resulting compatibility issues
* Updated dependencies

## 2.4.1 (2025-08-09)

### Chores

* Updated npm packages and Python requirements ahead of release, including adding `husky`
* Updated the CORIOLIX/OpenVDM integration script to take advantage of OpenVDM 2.11
* Updated pre-commit hook logic
* Updated INSTALL.md

## 2.4.0 (2025-05-07)

### Features

* Added a GitHub Actions workflow for CI
* Added Husky pre-commit linting (ESLint for JS/`.dist` files, flake8/pylint for Python) for both server and misc scripts
* Added the ability to set the client to view-only mode via docker-compose environment variables
* Added additional error handling to the CORIOLIX integration
* Moved port configuration to the top of the manifest file for visibility

### Bug Fixes

* Corrected `event_template` access permissions for `cruise_manager`s
* Fixed permission bugs in the edit-user API route
* Fixed the default Influx query to work with an OpenRVDAS install

### Chores

* Updated Node and Python dependencies and linting rules
* Updated inline documentation, copyright year, and INSTALL.md

## 2.3.4 (2024-10-19)

### Features

* Added `external_calls` routes for triggering external scripts via the API, plus tooling for cleaning up bad event/aux_data records
* Shortened API route paths used for exports

### Bug Fixes

* Added missing parameter validation so the generated Swagger docs are correct

### Chores

* Updated dependencies and `.gitignore` for external data export calls

## 2.3.3 (2024-09-06)

### Bug Fixes

* Fixed a bug where aux_data records would not be sent unless every field was present in the database

### Changes

* Updated email options and increased max file size; fixed an aux_data_influx bug

## 2.3.2 (2024-08-29)

### Features

* Added KML and GeoJSON output formats to the lowering nav CSV exporter, disabling resampling by default

### Chores

* Renamed and cleaned up the lowering nav exporter script, general codebase cleanup, and additional flake8/pylint fixes

## 2.3.1 (2024-08-06)

### Bug Fixes

* Fixed a query bug affecting event lookups

### Chores

* Updated libraries and unit tests

## 2.3.0 (2024-07-19)

### Features

* Refactored config files to support containerization; all file paths now root at `/data`, and added a file import script
* Added Docker-related files and updated default Docker behavior
* Added a retroactive ASNAP event feature to `sealog_asnap`
* Improved the event query builder to leverage full-text keyword search
* Removed the need to store `resetPasswordURL` on the user record; streamlined password-reset email logic to only execute when the transport is enabled

### Bug Fixes

* Fixed edge cases where `cruise_name`/`cruise_location` exist but are empty
* Fixed directory-creation errors when adding files to a lowering with a missing directory
* Fixed a manifest issue that prevented proper selection of the database name
* Fixed a missing variable bug in the file-import script

### Chores

* Updated dependencies and linted `utils.js` and other files

## 2.2.10 (2024-04-21)

### Features

* Added Mailjet email support via a new `node-mailjet`-based nodemailer transport
* New events are now only published once they are marked complete

### Bug Fixes

* Fixed a database initialization bug when the server is launched in development mode
* Fixed a 500 error and incorrect publish behavior for new events

### Chores

* Updated Docker-related files to `.dist` versions and removed a committed secret key
* Updated Node packages; bumped `follow-redirects`
* Added unit tests for the Mailjet integration

## 2.2.9 (2024-02-29)

### Chores

* Updated libraries, including bumping `nodemailer`
* Updated INSTALL.md and linted code

## 2.2.8 (2024-02-05)

### Bug Fixes

* Fixed an issue preventing non-admin users from changing their own password
* Re-enabled the `resetPasswordURL` variable

### Chores

* Major consolidation of code changes contributed from the SOI fork of sealog-server
* Linted recent changes

## 2.2.7 (2024-01-24)

### Changes

* Simplified database initialization and `manifest.js.dist`

### Chores

* Updated `mkdirp` and `requirements.txt`

## 2.2.6 (2024-01-21)

### Features

* Added an option for cropped files to include headers

### Bug Fixes

* Re-added `resetPasswordURL`, which had been mistakenly removed from the branch

### Chores

* Refactored `email_constants` and updated libraries
* Bumped `axios`, `mongodb`, `word-wrap`, `semver`, `fast-xml-parser`, and `@aws-sdk/credential-providers`

## 2.2.5 (2023-01-10)

### Features

* Added more options for filtering Influx data pulls; added a venv requirements file

### Bug Fixes

* Fixed an issue with cruise/lowering IDs not being included in export output

### Chores

* Bumped `jsonwebtoken`, `hapi-auth-jwt2`, and `json5`

## 2.2.4 (2022-06-10)

### Features

* Expanded the Influx importer to help repair records
* Added missing sort support to event API calls

### Bug Fixes

* Fixed a possible issue with event time filters
* Fixed a string being incorrectly interpreted as a boolean

### Chores

* Updated libraries and the Python wrapper for Sealog
* Bumped `minimist`

## 2.2.3 (2022-03-06)

### Bug Fixes

* Fixed auto-login functionality that had broken during a validations refactor

## 2.2.2 (2022-02-28)

### Bug Fixes

* Fixed record sanitizing for the WebSocket subscription
* Fixed the framegrab inserter and `sealog_repeater` scripts

### Features

* Added a sealog server-sync script to the repo

### Chores

* Updated `axios`, updated inline documentation

## 2.2.1 (2022-02-26)

### Bug Fixes

* Minor bug fix

## 2.2.0 (2022-02-26)

### Features

* Updated to Hapi v20
* Refactored Python scripts to reduce duplicate code

### Bug Fixes

* Fixed record sanitizing and pub/sub behavior for the update-event WebSocket subscription

### Chores

* Updated `manifest.js.dist` and other `.dist` config files
* Linted Python files

## 2.1.5 (2022-01-23)

### Features

* Refactored the password-reset email system

### Bug Fixes

* Fixed a bug in the "forgot password" logic
* Fixed grammatical errors in email text

### Chores

* Removed unused/accidentally-committed files
* Updated INSTALL.md

## 2.1.4 (2021-09-07)

### Features

* Added the option to include dive/lowering values in CSV exports

### Bug Fixes

* Fixed `get_cruises_by_lowering` route logic, including an edge case where a lowering happens on the last day of a cruise

### Chores

* Updated INSTALL.md

## 2.1.3 (2021-08-19)

* Version increment; no functional changes

## 2.1.2 (2021-08-01)

### Bug Fixes

* Fixed data export failing when `/tmp` is not on the same filesystem mount as the data export directory

### Chores

* Reduced duplicate code in data export scripts

## 2.1.1 (2021-07-24)

### Features

* `python_sealog` now supports a custom server URL and custom headers

### Bug Fixes

* Fixed a bug in the `influx_sealog` library that threw an error when no data was found in InfluxDB

## 2.1.0 (2021-05-12)

### Features

* Added the ability to auto-login via an iFrame
* Added `sealog_vessel_data_export.py.dist` and a lowering-nav-to-CSV export script
* Continued refinement of the reporting and data export scripts, including a generalized reporting framework

### Bug Fixes

* Fixed the login token not being created on the user POST route
* Fixed handling of a cruise with no lowerings

### Chores

* Extensive pylint cleanup of the Python `.dist` scripts
* Removed pre-2.1 legacy files
* Updated README.md and INSTALL.md

## 2.0.3 (2021-04-23)

### Features

* Added a URL query parameter to export cruise/lowering API calls in CSV format

## 2.0.2 (2021-04-21)

### Changes

* Updated the cruise create/update JOI validation objects, adding missing fields (including `metadata`)
* Added `sealog-cruiseSync.py.dist`
* Converted `sealog_vehicle_data_export` to a `.dist` file

## 2.0.1 (2021-04-13)

### Features

* Multiple server changes and feature additions

### Bug Fixes

* Fixed the `updateEvents` WebSocket feed sending the original (pre-update) event instead of the updated one
* Tweaked `newEvent`/`updatedEvent` WebSocket subscription behavior: when an event's timestamp is changed, its aux_data records are now deleted and the updated event is emitted on the `newEvent` subscription

### Chores

* Updated `sealog-auxDataInserter-influx.py.dist`

# 2.0.0 (2020-06-24)

### Features

* increase nodeJS dependency to v12.x
* supports sealog-client v2.x

### BREAKING CHANGES

* no longer supports nodeJS v8.x

## 1.0.0 (2020-04-20)

* supports nodeJS v8.x
* supports sealog-client v1.x
