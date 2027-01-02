# Installation Instructions

### Prerequisites

 - [MongoDB](https://www.mongodb.com) >=v6.x
 - [nodeJS](https://nodejs.org) >=21.x
 - [npm](https://www.npmjs.com) >=6.13.x
 - [git](https://git-scm.com)
 
 
#### Installing MongoDB 3.6 on Ubuntu 22.04 LTS

Install the dependecies:
```
sudo apt install gnupg wget apt-transport-https ca-certificates software-properties-common
```

Download/Install the GPG Keys for MongoDB:
```
curl -fsSL https://pgp.mongodb.com/server-6.0.asc |  sudo gpg -o /usr/share/keyrings/mongodb-server-6.0.gpg --dearmor
```

Setup the MongoDB Apt repository:
```
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-6.0.gpg ] https://repo.mongodb.org/apt/ubuntu jammy/mongodb-org/6.0 multiverse" | sudo tee /etc/apt/sources.list.d/mongodb-org-6.0.list
```

Use `apt` to install MongoDB:
```
sudo apt-get update
sudo apt-get install mongodb-org
```

Start MongoDB and setup to start at boot:
```
sudo systemctl start mongod
sudo systemctl status mongod
sudo systemctl enable mongod
```

#### Installing NodeJS/npm on Ubuntu 22.04 LTS

Download the nvm install script:
```
wget -qO- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
```
Install the LTS version of NodeJS using `nvm`
```
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"
nvm install --lts
NODE_VERSION=`node -v`
sudo ln -s $HOME/.nvm/versions/node/${NODE_VERSION}/bin/npm /usr/local/bin/
sudo ln -s $HOME/.nvm/versions/node/${NODE_VERSION}/bin/node /usr/local/bin/
```

### Clone the repository

```
git clone https://github.com/OceanDataTools/sealog-server.git
```

This should clone the repo to a directory called `sealog-server`

### Create the new configurations files

```
cd ./sealog-server
cp ./config/db_constants.js.dist ./config/db_constants.js
cp ./config/email_settings.js.dist ./config/email_settings.js
cp ./config/manifest.js.dist ./config/manifest.js
cp ./config/server_settings.js.dist ./config/server_settings.js
cp ./config/secret.js.dist ./config/secret.js
```

### Modify the configuration files

Set the `sealogDB` and `sealogDB_devel` names in the `./config/db_constants.js` file to meet your specific installation requirements.  If you are only running one instance of Sealog Server on the server then the defaults are sufficient

Set the `senderAddress` and `notificationEmailAddresses` locations in the `./config/email_settings.js` file to meet your specific installation requirements. These can also be set via the `SEALOG_SERVER_SENDER_ADDRESS` and `SEALOG_SERVER_NOTIFICATION_EMAIL_ADDRESSES` (comma-separated) environment variables instead of editing the file directly.

You will also need to configure the email integration used.  By default email is disabled.  Gmail OAuth2 integration is enabled automatically by setting the `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` environment variables; the distribution file also includes commented code blocks for mailgun and mailjet integration.

Set the `SERVER_PORT` value in the `./config/manifest.js` file to meet your specific installation requirements. If you are only running one instance of Sealog Server on the server then the default value is sufficient. If you plan to use SSL, add the complete privKey and fulchain filepaths to `<privKey.pem>` and `<fullchain.pem>`.

Set the `FILEPATH_ROOT` location in the `./config/server_settings.js` file to meet your specific installation requirements. `disableRegisteringUsers` and `reCaptchaSecret` in the same file can also be set via the `SEALOG_SERVER_DISABLE_REGISTERING_USERS` and `SEALOG_SERVER_RECAPTCHA_SECRET` environment variables instead of editing the file directly.

By default the server rejects events created or updated with a timestamp later than the current server time. To allow future-dated events, set `allowFutureEvents` to `true` in `./config/server_settings.js` or set the `SEALOG_SERVER_ALLOW_FUTURE_EVENTS` environment variable to `true`.

CSV exports can put chosen columns first and leave columns out; see [Configure the CSV export columns (optional)](#configure-the-csv-export-columns-optional) below.

Create a secret JWT encryption key and save it to the `./config/secret.js` file.  Create the key by running the following command:
```
node -e "console.log(require('crypto').randomBytes(256).toString('base64'));"
```
Save the key between the single quotes in the `secrets.js` file
i.e. `module.exports = '<replace with secret key>'`

### Configure the CSV export columns (optional)

Two settings shape every CSV export the server writes: the clients' export buttons, the `/events` and `/event_exports` routes with `format=csv`, and the export scripts in `./misc`. Both are empty by default, which leaves exports unchanged. JSON exports aren't affected.

| Setting in `./config/server_settings.js` | Environment variable (comma-separated) | Effect |
|---|---|---|
| `csvColumnOrder` | `SEALOG_SERVER_CSV_COLUMN_ORDER` | Puts the listed columns first, in the order listed |
| `csvColumnExclude` | `SEALOG_SERVER_CSV_COLUMN_EXCLUDE` | Leaves the listed columns out |

By default a CSV export lists `id`, `cruise_id`, `lowering_id`, `ts`, `event_value`, `event_author` and `event_free_text`, then the event option columns, then the aux data columns, each alphabetically. The columns are named:
- `event_option.<name>` for an event option, with `event_option.<name>.notation` for a vocabulary term's ID and, with `template_refs=true`, `event_option.<name>.sequence` for a sequence ID's sequence;
- `<data_source>.<data_name>_value` and `<data_source>.<data_name>_uom` for aux data, e.g. `vehicleRealtimeNavData.depth_value`;
- with `_2`, `_3`, ... added when an event repeats a name.

Entries in either list are matched against these names:
- An entry without `*` matches that column and its companions: `event_option.sample_id` also matches `event_option.sample_id.notation` and `.sequence`, and `vehicleRealtimeNavData.depth` matches `vehicleRealtimeNavData.depth_value` and `_uom`, as well as their `_2`, `_3` repeats.
- An entry with `*` matches whole column names, `*` standing for any text: `vehicleRealtimeNavData.*` matches one source's columns, `*.heading_value` heading from every source, `*_uom` every aux data unit column and `event_option.*.notation` every vocabulary notation column.
- Ordered columns follow the fixed ones. Columns matched by one entry keep the default order among themselves, and unlisted columns follow in the default order.
- Exclusions apply after ordering and can remove fixed columns too, e.g. `event_author`.
- Entries that match no column are ignored, so one list serves exports with and without aux data.

For example, to put each dive's sample IDs and vehicle position first, and drop the unit and frame grabber columns:
```
SEALOG_SERVER_CSV_COLUMN_ORDER=event_option.sample_id,vehicleRealtimeNavData.*
SEALOG_SERVER_CSV_COLUMN_EXCLUDE=*_uom,framegrabber.*
```
This gives exports that start:
```
id,cruise_id,lowering_id,ts,event_value,event_author,event_free_text,event_option.sample_id,vehicleRealtimeNavData.depth_value,vehicleRealtimeNavData.latitude_value,vehicleRealtimeNavData.longitude_value,...
```

The settings are read at startup, so restart the server after changing them. A `./config/server_settings.js` copied before 2.7.0 needs the `csvColumnOrder` and `csvColumnExclude` lines from `server_settings.js.dist` for either way of setting them to work. Docker installs pass `.env` to the container through the `env_file` block in `docker-compose.yml.dist`.

### Set up a view-only server (optional)

A server on shore is often a copy for viewing only. The web clients' `SEALOG_DISABLE_EVENT_LOGGING` setting only hides the logging pages. What users can change is decided by their roles, and every role except `event_watcher` can add events. On a server that others can reach:

1. Set `SEALOG_SERVER_REGISTERING_USER_ROLES=event_watcher`, so that people who sign up can only view. To approve each new account as well, set `SEALOG_SERVER_DISABLE_REGISTERING_USERS=true`. Restart the server.
2. In the web client, give `guest` and every other account that should only view just the `event_watcher` role. Servers installed before 2.8.1 have a `guest` account, without a password, that can add, edit and delete events. If the database is copied from the ship, its accounts and roles come with it, so check them after each copy.
3. Make sure the `admin` account's password is no longer the one it was installed with.

A `./config/server_settings.js` copied before 2.8.1 doesn't read `SEALOG_SERVER_REGISTERING_USER_ROLES`. Copy the `registeringUserRoles` line from `./config/server_settings.js.dist`, or change the roles in the file.

### Move installation to production location

```
sudo mv sealog-server /opt/
cd /opt/sealog-server`
```

### Install the nodeJS modules

```
npm install
```

### Starting the sealog-server in development mode

From a terminal run:
```
cd /opt/sealog-server
npm run start-devel
```

**This will start the server in development mode.**  This means that the server is in uber-verbose mode and that a new clean database is created each time the server starts (i.e. any data added from a previous run is blown away).

Running in development mode will create an admin account (testadmin:password) and regular user account (testuser:password). 

### Starting the server in production mode

From a terminal run:

```
cd /opt/sealog-server
npm start
```

**This will start the server in production mode.**  This mode will connect to a mongo database that was already setup for use with sealog-server.  If no database is found, sealog-server will attempt to create it.  Running in production mode for the first time will create an admin account (admin:demo) and 1 regular user account (guest).  Change the admin account's password right away.  There is no password set for the guest account, which can only view events.

If the server is only for viewing, see [Set up a view-only server (optional)](#set-up-a-view-only-server-optional).

The recommended way to setup Sealog to start at boot is to use Supervisor.  To install Supervisor no Ubuntu:

```
sudo apt-get install supervisor
```

Create a supervisor configuration file:
```
sudo pico /etc/supervisor/conf.d/sealog-server.conf
```

Copy/Paste the following into the file and that the desired user is `sealog`):
```
[program:sealog-server]
directory=/opt/sealog-server
command=node server.js
environment=NODE_ENV="production"
redirect_stderr=true
stdout_logfile=/var/log/sealog-server_STDOUT.log
user=sealog
autostart=true
autorestart=true
```

Start the sealog-server supervisor task:
```
sudo supervisorctl start sealog-server:
```

## Need to make everything available over port 80?

Sometimes on vessel networks it's only possible to access web-services using the standard network ports (i.e. 80, 443).  To use sealog server on these types of networks the API and websocket services will need to be tunnelled through port 80... luckily Apache makes this relatively easy.

### Prerequisites

 - [apache](https://httpd.apache.org)
 - [mod_proxy](https://httpd.apache.org/docs/2.4/mod/mod_proxy.html)
 - [mod_proxy_wstunnel](https://httpd.apache.org/docs/2.4/mod/mod_proxy_wstunnel.html)
 
 Make sure these modules have been enabled within Apache and that Apache has been restarted since the modules were enabled.
 
 ### Update the Apache site configuration
 
 Add the following code block to the apache site configuration (on Ubuntu this is located at: `/etc/apache2/sites-available/000-default.conf`)
 
```
ProxyPreserveHost On
ProxyRequests Off
ServerName <serverIP>
ProxyPass /sealog-server/ http://<serverIP>:8000/sealog-server/
ProxyPassReverse /sealog-server/ http://<serverIP>:8000/sealog-server/
ProxyPass /ws ws://<serverIP>:8000/
ProxyPassReverse /ws ws://<serverIP>:8000/
```

You will need to reload Apache for the changes to take affect.
```
sudo service apache2 restart
```

If everything went correctly you should not be able to access the sealog-server API at `http://<serverIP>:8000/sealog-server/` and the sealog websocket service at `ws://<serverIP>:8000/ws`

## Need to make everything available over port https?

By default sealog-server runs over http.  To run the server over https uncomment the following commented lines at the top of the `./config/manifest.js` file and replace `<privKey.pem>` and `<fullchain.pem>` with the appropriate cert files:

```
  tlsOptions = {
    key: Fs.readFileSync(process.env.SEALOG_SERVER_TLS_PRIVKEY || '<privKey.pem>'),
    cert: Fs.readFileSync(process.env.SEALOG_SERVER_TLS_FULLCHAIN || '<fullchain.pem>')
  };
```

**Note:** Make sure the user running the sealog-server process has read access to the certificate files.  Make sure any clients communicating with the server know to use TLS.

# Enabling Additional Functionality

Although Sealog-Server is written in NodeJS, many of the additional functionality is written in Python3 (v3.11+).  These additional features are completely optional and do not have to be configured to install and run Sealog but greatly add to the overall usefulness of the platform.

## Prerequisites
It is recommended to setup a python virtual environment within the sealog-server root directory from which to run the python scripts.

Install the required packages:
```
sudo apt-get install python3 python3-dev python3-pip python3-venv
```

Goto the sealog-server installation directory and create the python virtual environment.
```
cd /opt/sealog-server
python3 -m venv ./venv
```

If the system's default `python3` is older than 3.11 (e.g. Ubuntu 22.04 or RHEL/Rocky/Alma 8 and 9), install a newer Python alongside it and use it to create the virtual environment instead:
```
# Ubuntu 22.04
sudo apt-get install python3.11 python3.11-venv
# RHEL/Rocky/Alma 8 or 9
sudo dnf install python3.11

python3.11 -m venv ./venv
```

Activate the python virtual environment and install the requried python libraries
```
source ./venv/bin/activate
pip install -r requirements.txt
```

## Automatic Snapshot (ASNAP)

Automatic snapshots or ASNAP is a service that when enabled will submit an ASNAP event to the sealog-server at a specifed interval.  The ASNAP service is useful for ensuring there is a minimum resolution of events during a cruise or lowering.  Without ASNAP there could be huge periods of a cruise or lowering where there is no information about the vessel or vehicle.

### Configuring the ASNAP service:
```
cp /opt/sealog-server/misc/sealog_asnap.py.dist /opt/sealog-server/misc/sealog_asnap.py
```

Edit the supervisor configuration file:
```
sudo pico /etc/supervisor/conf.d/sealog-server.conf
```

Append the following to the supervisor configuration file (assumes the desired user is `sealog`):
```
[program:sealog-asnap]
directory=/opt/sealog-server/misc
command=/opt/sealog-server/venv/bin/python sealog_asnap.py
redirect_stderr=true
stdout_logfile=/var/log/sealog-asnap_STDOUT.log
user=sealog
autostart=true
autorestart=true
stopsignal=QUIT
```

The default ASNAP interval is 10 seconds.  To change that add the `--interval <seconds>` argument to the command statement. i.e.

```
command=/opt/sealog-server/venv/bin/python sealog_asnap.py --interval 300
```

## Auto-Actions

Auto-Actions is a service that triggered additional actions based on submitted events.  This can include setting lowering milestones in real-time via events, turning on/off the ASNAP service or really anything that can be initiated using python.  The sealog-server repository includes a boilerplate auto-actions script that is useful to users of the sealog-client-vehicle project.  In it's default behavior this script will enable/disable the ASNAP server when it detects a "Descending"/"On Surface" events.  It will also update the lowering start/stop times and lowering milestones based on the corresponding events.

### Configuring the Auto-Actions service:
```
cp /opt/sealog-server/misc/sealog_auto_actions.py.dist /opt/sealog-server/misc/sealog_auto_actions.py
```

Edit the supervisor configuration file:
```
sudo pico /etc/supervisor/conf.d/sealog-server.conf
```

Append the following to the supervisor configuration file (assumes the desired user is `sealog`):
```
[program:sealog-auto-actions]
directory=/opt/sealog-server/misc
command=/opt/sealog-server/venv/bin/python sealog_auto_actions.py
redirect_stderr=true
stdout_logfile=/var/log/sealog-auto-actions_STDOUT.log
user=sealog
autostart=true
autorestart=true
stopsignal=QUIT
```

## Post-Lowering and Post-Cruise Data Exports

One of the first things operators will want to do after they install Sealog is figure out how to get data out of it an into files they can give to their customers.  The sealog-server repository includes 2 files to help with the data export process.  The `sealog_vehicle_data_export.py` file is for exporting sealog data from vehicle-focused installations.  The `sealog_vessel_data_export.py` file is for exporting sealog data from vessel-focused installations.

### Configuring the data export script:

First the appropriate boilerplate file needs to be enabled.

```
cp /opt/sealog-server/misc/sealog_vehicle_data_export.py.dist /opt/sealog-server/misc/sealog_data_export.py
```
or
```
cp /opt/sealog-server/misc/sealog_vessel_data_export.py.dist /opt/sealog-server/misc/sealog_data_export.py
```

Next the `sealog_data_export.py` file needs to be customized for the actual installation.  Open the file and change the following variables to match the desired behavior.

Sealog for Vehicles:
```
EXPORT_ROOT_DIR = '/data/sealog-export'
VEHICLE_NAME = 'Explorer'
```

Sealog for Vessels:
```
EXPORT_ROOT_DIR = '/data/sealog-export'
VESSEL_NAME = 'Discoverer'
```

