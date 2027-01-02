# User roles

A user can have several roles, and may do what any of them allows. After a user's roles change they must log in again.

| Role | For |
|---|---|
| `admin` | Everything. The only role that can create and delete cruises and lowerings |
| `cruise_manager` | Describing the cruise and its lowerings, and managing event templates |
| `template_manager` | Managing event templates |
| `event_manager` | Reviewing and logging events |
| `event_logger` | Logging events |
| `event_watcher` | Viewing events, cruises and lowerings |
| `power_logger` | Logging events, including with admin-only event templates. Can't edit templates |

Every role except `event_watcher` can add events. For accounts that should only view, use `event_watcher` alone. The `guest` user has no password and, since 2.8.1, only this role on new installs. See "Set up a view-only server" in `INSTALL.md`.

Cruise managers and template managers are typically visiting scientists who may not have been trained on Sealog. These roles leave out anything that could damage a cruise's record.

Only admins can create, edit and delete system event templates. Those marked admin-only are listed just for admins and power loggers.

## Managing user accounts

| | Cruise managers | Admins |
|---|---|---|
| Create users, reset passwords | yes, except for admins and system users | yes |
| Add and remove roles | only `cruise_manager`, `template_manager` and `event_logger` | all |
| Change other users' username or full name; disable or delete users | no | yes |

This lets a visiting scientist with the `cruise_manager` role look after the accounts of the others on board. A user's other roles are kept when a cruise manager edits them.

Users can change their own username, full name and password, but not their own roles, unless they are a cruise manager or admin.

## Hidden cruises and lowerings

Only admins can see a hidden cruise or lowering. With the `useAccessControl` setting on, so can the users on its access list.

The same goes for the events logged during it, their aux data and exports, and live updates. An event during both a hidden cruise and a hidden lowering needs access to both. Others can still log events during a hidden cruise, but won't see them afterwards.

Scripts that react to live events, such as those adding aux data, need the token of an admin or of a user on the access list.

## Editing cruises and lowerings

| | Cruise managers can edit | Admins only |
|---|---|---|
| Cruise | name, location, description, files, tags, participants | everything else, such as the ID, dates, vessel, PI, ports, hidden status and access list |
| Lowering | location, description, files, tags | everything else, such as the ID, dates, milestones, stats, hidden status and access list |

- Cruise managers can edit only the cruise in progress and the lowerings within its dates, including their files. Past and future cruises are left to admins.
- The server refuses an update that would change an admin-only field with a `403` naming the fields, and saves nothing. Sending an admin-only field's current value is fine.
- `cruise_additional_meta` and `lowering_additional_meta` are replaced as a whole. Admin-only metadata a cruise manager's update leaves out is kept.
- A field not listed as editable is admin-only, including any custom metadata. The editable ones are in `managerFields` in `lib/access_control.js`.
- Dates are admin-only because they decide which lowerings and events belong to a cruise. Milestones and stats are because they are important metadata that is easy to damage.
