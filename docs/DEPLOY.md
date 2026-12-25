# Putting the game online

This guide puts the game on one small Google Cloud machine in Toronto (`northamerica-northeast2`),
with a Cloud Storage bucket in Toronto for copies of the data. You run every command yourself:
nothing in this repository deploys by itself. It takes about an hour the first time.

What runs where:

- **The machine (a VM)** runs two containers with Docker Compose (`deploy/compose.yaml`): the game
  server, and Caddy in front of it. Caddy gets an HTTPS certificate for your domain by itself and
  renews it, and passes every request and WebSocket on to the server.
- **The data** is written by the server to a Docker volume on the machine's disk: the database,
  one archive folder per game, and a database backup every 30 minutes (`docs/DATA.md`).
- **The bucket** gets a copy of every game's archive and of every backup, a few seconds after
  each is made. The server may only add files to it: it cannot read, change or delete them.

Commands marked "on your computer" run in a terminal on your own computer, in this repository.
Commands marked "on the VM" run in an SSH session on the machine (step 6 shows how to open one).

## What you need

- A Google Cloud account that can create projects and link them to a billing account.
- The Google Cloud CLI on your computer (https://cloud.google.com/sdk/docs/install), signed in with
  `gcloud auth login`.
- A domain name where you can add a DNS record, for example a subdomain your university's IT gives
  you. Participants see it in the address bar, so choose a neutral one such as
  `orchard.yourlab.example.edu`, not one that says what is being studied.
- This repository with your study files, committed to git.
- Node 22 on your computer for the checks in step 10 (`npm ci` once in the repository).

## The names used below

Run this on your computer and keep the terminal open; every later command uses these names. Project
and bucket names must be unique across all of Google Cloud, so add something of your own.

```sh
PROJECT_ID=orchard-game-2027             # small letters, digits and -, 6 to 30 characters
REGION=northamerica-northeast2           # Toronto
ZONE=northamerica-northeast2-a
VM=orchard-game
BUCKET=orchard-game-data-2027
SA=orchard-game                          # the VM's service account
SA_EMAIL=$SA@$PROJECT_ID.iam.gserviceaccount.com
DOMAIN=orchard.yourlab.example.edu
```

## 1. A project with billing

On your computer:

```sh
gcloud projects create $PROJECT_ID --name="Orchard game"
gcloud billing accounts list                       # note the ACCOUNT_ID of the one to use
gcloud billing projects link $PROJECT_ID --billing-account=ACCOUNT_ID
gcloud config set project $PROJECT_ID
gcloud config set compute/region $REGION
gcloud config set compute/zone $ZONE
gcloud services enable compute.googleapis.com storage.googleapis.com iam.googleapis.com
```

A budget alert emails the billing account's admins when spending passes half and nine tenths of
the amount. Use the billing account's currency (for example `80CAD`):

```sh
gcloud services enable billingbudgets.googleapis.com
gcloud billing budgets create --billing-account=ACCOUNT_ID --display-name="Orchard game" \
  --budget-amount=60USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 \
  --filter-projects=projects/$PROJECT_ID
```

## 2. Choosing the machine

Use an **e2-medium**: 2 virtual CPUs (shared, 1 on average) and 4 GB of memory.

- The game server is light. In the load test (`tests/e2e/load`), 50 games of four players at once
  used about a quarter of one laptop core and 150 MB of memory. A study usually has a few games at a
  time. An e2-medium should run about 25 games at once with room to spare (an estimate from that
  test; it was not measured on a VM).
- An e2-small (half a CPU on average, 2 GB) would run a small study too, and half the price. But
  the game loop, 30 times a second, is what participants feel, and the e2-medium's whole CPU on
  average leaves room for busy sessions and for building a new image on the machine (a minute or
  two of full CPU; the build needs under 1 GB of memory).
- For a session with more than about 25 games at once, change to an **e2-standard-2** (2 whole
  CPUs, 8 GB) for that time: see "Changing the machine size" under step 13.

The disk: 30 GB. Each five-minute game of four adds about 2 MB to the database, and the server
keeps its 48 newest backups on the disk (each about a fifth of the database). 300 games come to
about 0.6 GB of database and up to 6 GB of backups, next to about 3 GB for Debian and Docker.

What it costs, roughly, in US dollars in Toronto (prices change; check
https://cloud.google.com/products/calculator):

| item | about a month |
|---|---|
| e2-medium VM, running all month | 27 (e2-standard-2: 54) |
| 30 GB balanced disk | 3 |
| static IPv4 address, in use | 4 (an address kept while no VM uses it costs 7) |
| bucket: archives and 30 days of backups | under 5 for a few hundred games |
| traffic to participants (about 20 MB each) | 2 for 1000 participants |
| nightly disk snapshots, 14 days (optional, step 4) | about 1 |

So about US$35 to 45 a month while it runs. A stopped VM costs only its disk and address.

## 3. The bucket and the server's account

The server signs in to Cloud Storage as the VM's own service account, through the VM's metadata
server (Application Default Credentials). There is no key file to make, copy or keep safe: do not
create one. The account gets one role on this one bucket, `roles/storage.objectCreator`: it may add
files, and nothing else. It cannot read, replace or delete them, so a broken or misused server
cannot harm the copies.

On your computer:

```sh
gcloud iam service-accounts create $SA --display-name="Orchard game server"
gcloud storage buckets create gs://$BUCKET --location=$REGION \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member=serviceAccount:$SA_EMAIL --role=roles/storage.objectCreator
gcloud storage buckets update gs://$BUCKET --lifecycle-file=deploy/lifecycle.json
gcloud storage buckets describe gs://$BUCKET
```

The last command should show the location `NORTHAMERICA-NORTHEAST2`, public access prevention
`enforced`, uniform bucket-level access on, and the lifecycle rule.

- **Uniform access and public access prevention**: access is decided for the whole bucket by IAM
  only, and nothing in it can ever be made public.
- **The lifecycle rule** (`deploy/lifecycle.json`) deletes database backups (files ending in
  `.sqlite.gz`) 30 days after they were made. Game archives are kept. Change `"age"` for another
  number of days. Cloud Storage keeps deleted files for 7 more days by default (soft delete).

## 4. The address, the firewall and the VM

On your computer:

```sh
gcloud compute addresses create orchard-game-ip --region=$REGION
gcloud compute addresses describe orchard-game-ip --region=$REGION --format="value(address)"
```

Note the address: the DNS record in step 5 points to it. Keeping it reserved means it never changes,
also if the VM has to be made again.

Open ports 80 and 443 to the machines tagged `orchard-game-web`. Caddy needs port 80 to get and renew
its certificate, and sends visitors on to HTTPS there.

```sh
gcloud compute firewall-rules create orchard-game-web --network=default --direction=INGRESS \
  --action=ALLOW --rules=tcp:80,tcp:443 --source-ranges=0.0.0.0/0 --target-tags=orchard-game-web
```

Make the VM, with the service account attached:

```sh
gcloud compute instances create $VM --zone=$ZONE --machine-type=e2-medium \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-balanced \
  --address=orchard-game-ip --tags=orchard-game-web \
  --service-account=$SA_EMAIL --scopes=cloud-platform \
  --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
  --deletion-protection
```

- `--scopes=cloud-platform` is needed: without it the VM gets read-only access to Cloud Storage and
  every upload fails with "insufficient scopes". The service account's single role still limits
  what it can do.
- `--deletion-protection` stops the VM, and with it the disk and its data, from being deleted by
  mistake.
- New projects have a network called `default` that lets SSH in. If yours does not (some
  organisations turn it off), ask your IT, or make one with
  `gcloud compute networks create default --subnet-mode=auto` and a firewall rule for tcp:22.

Optional, recommended: a snapshot of the whole disk every night, kept 14 days. If the VM breaks, a
copy of it comes back from the newest snapshot in a few minutes (step 15). The start time is UTC.

```sh
gcloud compute resource-policies create snapshot-schedule orchard-game-nightly --region=$REGION \
  --daily-schedule --start-time=07:00 --max-retention-days=14 --storage-location=$REGION
gcloud compute disks add-resource-policies $VM --zone=$ZONE --resource-policies=orchard-game-nightly
```

## 5. The DNS record

At the service that manages your domain, add one record:

| type | name | value | TTL |
|---|---|---|---|
| A | your domain, e.g. `orchard.yourlab.example.edu` | the address from step 4 | 300 |

Do not add an AAAA record. Then wait until your computer finds it:

```sh
dig +short $DOMAIN          # or: nslookup $DOMAIN
```

It must print the address from step 4 before you start Caddy in step 9. Let's Encrypt checks the
name when Caddy asks for a certificate, and after five failed tries in an hour it refuses that name
for the rest of the hour.

## 6. Docker on the VM

Open an SSH session (on your computer):

```sh
gcloud compute ssh $VM --zone=$ZONE
```

On the VM, install Docker from Docker's own packages (https://docs.docker.com/engine/install/debian/):

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER
exit
```

Open the SSH session again (so the `docker` group applies) and check: `docker run --rm hello-world`.

Debian installs its own security updates by itself. Docker's packages are not updated by
themselves, so Docker never restarts the game in the middle of a session. Update Docker, and reboot
for a new kernel, between sessions only (step 13).

## 7. The code on the VM

The VM holds a checkout of this repository in `~/orchard`. On the VM, either clone it from where
you keep it (for a private repository, give the VM a read-only deploy key or token):

```sh
git clone <your repository address> ~/orchard
```

or copy the last commit from your computer:

```sh
# on your computer, in the repository
git archive --format=tar.gz --prefix=orchard/ -o /tmp/orchard.tar.gz HEAD
gcloud compute scp /tmp/orchard.tar.gz $VM:~ --zone=$ZONE
# on the VM
tar -xzf ~/orchard.tar.gz -C ~
```

Keep your study files (`config/`) in the repository and change them there, so the repository and
the VM never disagree.

## 8. The settings

On the VM:

```sh
cd ~/orchard/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 24                     # a new admin token: copy it
nano .env
```

Fill in `DOMAIN`, `ACME_EMAIL`, `ADMIN_TOKEN` (the token you just made), `GCS_BUCKET` (the bucket from
step 3) and `GCS_PREFIX` (a folder for this server's files, such as `pilot-2027`). Each setting is
explained in the file. An admin token may use only letters, digits and `. _ ~ + / = -`, at least 16
of them; `openssl rand -hex 24` always gives a valid one, and the server refuses to start with an
invalid one and says why. Keep the admin token in your password manager: it opens the admin pages
and the data.

If a study lists a condition whose game lasts longer than 6 minutes (several or longer rounds), raise
`DRAIN_SECONDS` to at least its whole length (every round's countdown and play, and the breaks) and
`STOP_GRACE_PERIOD` to at least `DRAIN_SECONDS` plus 60 seconds; see step 13. The server warns at
start about each condition longer than `DRAIN_SECONDS`.

The server's container may use at most `APP_MEMORY_MB` (1024) of memory, with Node's heap at
`APP_HEAP_MB` (768). A server that grows past them is restarted by Docker on its own, and Caddy and
the machine are not touched; games running then are recovered as interrupted (step 15). The load
test's 50 games at once used about 150 MB, so the defaults leave plenty of room on an e2-medium.

## 9. Start

On the VM, in `~/orchard/deploy`:

```sh
docker compose build                     # makes the image; a few minutes the first time
docker compose run --rm --no-deps app node apps/server/dist/cli/validate.js
docker compose run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose up -d
docker compose ps
```

- The two `run` lines check the study files and the Caddy settings before anything starts. The first
  must end with "No problems found." (warnings, such as the placeholder consent text, are listed
  above it).
- After `up -d`, `docker compose ps` should show `app` as `healthy` within a minute, and `caddy` as
  `running`.
- `docker compose logs app` shows the study links, with your domain, and `docker compose logs caddy`
  should say "certificate obtained successfully" within a minute.

From now on the containers start by themselves when the VM starts.

## 10. Check that it works

On your computer, in the repository. The smoke test checks everything a participant's browser
needs, without changing anything, so it is safe at any time, also during a session. It reads the
admin token from `SMOKE_ADMIN_TOKEN`; `read -rs` takes it without showing it or keeping it in the
shell's history:

```sh
read -rs SMOKE_ADMIN_TOKEN && export SMOKE_ADMIN_TOKEN     # paste the admin token, then Enter
npm run smoke -w @river/e2e -- --url https://$DOMAIN --study pilot-prolific
```

Use the id of your own study. Each line is `ok`, `warn` or `fail`, and the last line says how many
failed:

| line | what it checks |
|---|---|
| health | the server answers, and is taking participants |
| study page, study | the study's page loads, and the server has the study |
| headers | the server's security headers reach the browser once each, and its Content-Security-Policy names your domain |
| assets | the game's files are cached for a year and compressed |
| certificate, http | the certificate is valid (and for how long), and port 80 sends people on to HTTPS |
| websocket | a WebSocket goes through Caddy to the server and back |
| studies, bucket, backups | with the admin token: the studies and which are paused, uploads to the bucket (and the last error if any fail), the newest backup |

Then, before any real participant comes, play the test study with two scripted participants. It
needs Chromium for Playwright once (`npx playwright install chromium`):

```sh
npm run smoke -w @river/e2e -- --url https://$DOMAIN --play
```

Two browsers go through the `local-test` study from the link to the completion code, in about a
minute, and the last line checks that their game was saved, archived and copied to the bucket. It
adds two sessions and a game to `local-test` only. Look at the copies yourself:

```sh
gcloud storage ls -r gs://$BUCKET/
```

Then open the admin pages at `https://<your domain>/admin` with the token, and try the study yourself
in two browser windows, with made-up Prolific ids of 24 letters or digits:
`https://<your domain>/s/local-test?PROLIFIC_PID=<24>&STUDY_ID=<24>&SESSION_ID=<24>`.

When you are done testing, pause `local-test` in the admin pages, so nobody can take it. Resume it
when you want to run `--play` again.

## 11. Running a study

- The study links are in the server's log: `docker compose logs app | grep "Study link"`. For
  Prolific they carry the `{{%PROLIFIC_PID%}}` placeholders to paste into Prolific as they are.
- Publish on the platform only after the checks in step 10 pass.
- During a session, the admin pages show the queues, the games (you can watch one) and the
  sessions. The data can be downloaded there at any time (the export, `docs/DATA.md`).
- The checklist for before, during and after a study is `docs/STUDY-DAY.md`; the platforms'
  settings are in `docs/PLATFORMS.md`.

## 12. Changing the study files

The server reads `config/` when it starts, so a change needs a restart, and a restart should wait
for a quiet moment (step 13). The VM's `config/` folder is the checkout's, given to the container
read-only, so no new image is needed:

1. Change the files in the repository on your computer, run `npm run validate`, and commit.
2. On the VM: `cd ~/orchard && git pull` (or copy the files as in step 7).
3. Check them: `cd deploy && docker compose run --rm --no-deps app node apps/server/dist/cli/validate.js`
4. Restart when no game is running (steps 2 to 4 of step 13): `docker compose restart app`

Once a study has started, add a new condition file rather than changing one in use: each game keeps
the exact settings it was played with, but a changed file makes later games differ from earlier ones
under the same name. What a restart does to people already in, and what a changed study file means
for them, is in `docs/CONFIG.md`, "Changing files during a study".

## 13. Updating safely

When the server stops (an update, a restart, `docker compose stop`), it turns new participants away
at once and lets running games finish, for up to `DRAIN_SECONDS` (6 minutes). A game still running
after that is stopped, and its players get the study's `onInterrupted` outcome. A default game
lasts 305 seconds and `two-rounds` 325; for a condition with more or longer rounds, `DRAIN_SECONDS`
must be at least its longest game and `STOP_GRACE_PERIOD` at least `DRAIN_SECONDS` plus 60 seconds
(step 8). Meanwhile new participants see "Not open right now", for as long as the drain lasts, so
deploy between sessions. Everyone else (reading
the instructions, waiting, answering the questions after) carries on when the server is back, after
a pause of about 10 to 20 seconds. So update when no game is running:

1. Get the new code and build the new image. The running server is not touched, but the build keeps
   the CPU busy for a minute or two, so do it when few or no games are running.

   ```sh
   cd ~/orchard && git pull && cd deploy
   docker tag river-game river-game:previous        # the image now running, to go back to
   docker compose build
   docker compose run --rm --no-deps app node apps/server/dist/cli/validate.js
   ```

2. Pause the study on Prolific (or SONA), so nobody new arrives.
3. Pause the study in the admin pages. People already in go on and may still form games.
4. Wait until the admin overview shows no running game. Nobody can start a game once the restart
   begins.
5. Restart with the new image, and check:

   ```sh
   docker compose up -d
   docker compose ps
   ```

   Then run the first check of step 10 on your computer.
6. Resume the study in the admin pages, then on the platform.

If the new version is wrong, go back to the one before, without building:

```sh
docker tag river-game:previous river-game && docker compose up -d
```

**Changing the machine size, updating Docker, rebooting.** These stop the server with little time to
let games finish, so do them only when no participants are in (steps 2 to 4, and wait a while).
Changing the size needs the VM stopped (on your computer):

```sh
gcloud compute instances stop $VM --zone=$ZONE
gcloud compute instances set-machine-type $VM --zone=$ZONE --machine-type=e2-standard-2
gcloud compute instances start $VM --zone=$ZONE
```

## 14. Backups, and restoring one

Where the data is, and how long it is kept:

| what | where | kept |
|---|---|---|
| the database (`river.sqlite`) | the Docker volume `river_data` | always |
| one archive per game (`archive/<game_id>/`: events, positions, settings) | the volume, and the bucket under `<GCS_PREFIX>/archive/` | always |
| a database backup every `BACKUP_MINUTES` (30) when something changed | the volume (`backups/`, the newest 48), and the bucket under `<GCS_PREFIX>/backups/` | 30 days in the bucket |
| a snapshot of the whole disk (if you set it up in step 4) | Compute Engine | 14 days |

The answers to the questions, and who took part, are only in the database and its backups. The
game archives in the bucket hold every game's events and positions, also for games after the last
backup. So losing the VM's disk loses at most the last `BACKUP_MINUTES` of answers. Lower it (for
example to 10) during sessions if that matters more than the space the backups take.

To list the backups on the VM: `docker compose exec app ls -l /data/backups` (names are UTC times).

**Restoring a backup on the same VM** takes the database back to the time of the backup. Do it only
when nobody is in. Games played after the backup stay in the bucket, but the restored database does
not know them, so game numbers start again after the last game in the backup. To keep their old and
new archives apart, set a new prefix before you start again. On the VM, in `~/orchard/deploy`:

```sh
docker compose stop app
docker compose run --rm --no-deps app sh -c 'cd /data && d=before-restore-$(date +%Y%m%d-%H%M) && mkdir $d && (mv river.sqlite* archive $d/ 2>/dev/null; true) && gunzip -c backups/river-20270115T140000000Z.sqlite.gz > river.sqlite'
nano .env                                # set GCS_PREFIX to a new folder, e.g. pilot-2027-restored
docker compose up -d
```

Use the name of the backup you chose. The database, its log files and the archive folder that were
there are kept in the `before-restore-...` folder of the volume. At the start the server writes an
archive only for a game the restored database has none recorded for; the archives of the other
games stay in the `before-restore-...` folder and in the bucket under the old prefix, so keep both.

## 15. If the VM breaks or is lost

Usually nothing is needed: if the VM or Docker restarts, the containers start again by themselves.
Games that were running are marked interrupted at the start, and their players get the study's
`onInterrupted` outcome. Google moves e2 VMs to other hardware while they run during its maintenance,
so that rarely happens.

If the VM cannot be used any more, make a new one with the same name and address, in one of two
ways, and then bring in the newest backup from the bucket. Everything runs on your computer unless
it says otherwise.

If the old VM still exists, it holds the name and the address. Delete it, but keep its disk, so
nothing on it is lost:

```sh
gcloud compute instances update $VM --zone=$ZONE --no-deletion-protection
gcloud compute instances delete $VM --zone=$ZONE --keep-disks=boot
```

**A. From the newest snapshot (step 4).** The new VM comes back with the code, the settings,
Docker, the certificate and the data as they were at the snapshot, and starts the game by itself:

```sh
gcloud compute snapshots list --filter="sourceDisk~$VM"
gcloud compute disks create $VM-restored --zone=$ZONE --source-snapshot=<snapshot name> --type=pd-balanced
gcloud compute instances create $VM --zone=$ZONE --machine-type=e2-medium \
  --disk=name=$VM-restored,boot=yes,auto-delete=no \
  --address=orchard-game-ip --tags=orchard-game-web \
  --service-account=$SA_EMAIL --scopes=cloud-platform --deletion-protection
gcloud compute disks add-resource-policies $VM-restored --zone=$ZONE --resource-policies=orchard-game-nightly
```

**B. Without snapshots**, make the VM and set it up again: steps 4 and 6 to 9, but stop after
`docker compose build`, before anything starts.

**Then, either way, the newest backup.** The bucket's newest backup is at most `BACKUP_MINUTES`
old, newer than any snapshot. The VM's account cannot read the bucket, so download it with your
own account and copy it to the VM:

```sh
gcloud storage ls gs://$BUCKET/<GCS_PREFIX>/backups/ | tail -3
gcloud storage cp gs://$BUCKET/<GCS_PREFIX>/backups/<newest>.sqlite.gz .
gcloud compute scp <newest>.sqlite.gz $VM:~ --zone=$ZONE
```

On the VM, in `~/orchard/deploy`, put it in the data volume's backups folder, then restore it with
the commands of step 14 (with its name, and a new `GCS_PREFIX`):

```sh
docker compose run --rm --no-deps -v ~/<newest>.sqlite.gz:/restore.sqlite.gz:ro app sh -c 'mkdir -p /data/backups && cp /restore.sqlite.gz /data/backups/<newest>.sqlite.gz'
```

The address and the DNS record stay the same, so participants' links keep working. If the zone
(`northamerica-northeast2-a`) itself is down, use `-b` or `-c`: the address works in any zone of the
region.

Keep a copy of `deploy/.env` (or at least the admin token) off the VM, so a new VM can be set up
with the same settings.

## 16. Logs, and what to look at when something is wrong

On the VM, in `~/orchard/deploy` (times are UTC):

```sh
docker compose ps                        # is everything up and healthy
docker compose logs --tail=200 app       # the server: starts, games, uploads, problems
docker compose logs -f app               # the same, as it happens (Ctrl-C to stop)
docker compose logs --since=1h caddy     # certificates, and requests the server could not answer
df -h / && docker system df              # disk space
```

Each container keeps its log in files of at most 10 MB, the newest 5. Neither log holds
participant ids: Caddy keeps no list of requests, and leaves the query string out of its error lines.

| what you see | what to do |
|---|---|
| `app` is not `healthy` | `docker compose logs app`: a problem in the study files or settings is written there in plain words |
| the browser says the certificate is not valid | `docker compose logs caddy`: the DNS record must point to the address, and ports 80 and 443 must be open (step 4) |
| the smoke test's `bucket` line fails with "insufficient scopes" | the VM was made without `--scopes=cloud-platform`: stop it, run `gcloud compute instances set-service-account $VM --zone=$ZONE --service-account=$SA_EMAIL --scopes=cloud-platform`, start it |
| `bucket` fails with "does not have storage.objects.create access" | the role from step 3 is missing on the bucket |
| uploads failed for a while | nothing: every file waits in the server's list and is tried again, for as long as it takes |
| the disk is nearly full | The server skips database backups while the free space is under about 2.5 times the database (one warning in its log, "Skipped the database backup"), and `https://$DOMAIN/api/health` shows the free space (`disk.low` is true under twice the database). `docker builder prune` removes old build files, and backups already in the bucket can go from `/data/backups`. For a bigger disk, `gcloud compute disks resize $VM --zone=$ZONE --size=50GB`, then reboot the VM between sessions: Debian grows the file system when it starts |

## 17. At the end of the study

Download the export with the private files from the admin pages and keep it apart from the rest
(`docs/DATA.md`). Copy what you want to keep from the bucket (`gcloud storage cp -r`). Then, on your
computer, stop paying for the VM, its disk and its address:

```sh
gcloud compute instances update $VM --zone=$ZONE --no-deletion-protection
gcloud compute instances delete $VM --zone=$ZONE
gcloud compute addresses delete orchard-game-ip --region=$REGION
```

The bucket and its files stay until you delete them.

## For developers

**The image** (`Dockerfile`) is built in three stages, from Node 22 on Debian slim:

1. `build`: `npm ci`, then `npm run build` (the client with Vite, the server with esbuild).
2. `deps`: only the packages the server bundle imports at run time, at the lockfile's versions,
   installed with `npm ci --omit=dev`. `deploy/runtime-deps.mjs` reads the bundle's imports and
   writes their package.json and lockfile from the repository's lockfile. `npm ci --omit=dev -w
   @river/server` would also install the `colyseus` package, which `apps/server/package.json` lists
   but the bundle never imports, and with it uWebSockets.js, Vite and TypeScript: about 180 MB
   more. Its tests: `node --test deploy/test/*.test.mjs`.
3. The runtime: `node_modules` from `deps`, `apps/server/dist`, `apps/client/dist` and `config/`, as
   the user `node`. `CONFIG_DIR`, `DATA_DIR` and `CLIENT_DIR` are set; `/data` is the only folder
   the server may write. A health check calls `/api/health` every 30 seconds. Node is the main
   process (with compose's `init: true` in front), so `docker stop` sends it SIGTERM and the drain
   runs.

**Behind Caddy**, the server takes the participant's address from `X-Forwarded-For` when the request
comes from a private address (`TRUST_PROXY`, by default `loopback, linklocal, uniquelocal`), as
Caddy's does on the compose network. Caddy sets that header itself and ignores one sent by a browser, so the rate
limits and the admin lockout count each participant's own address. Caddy
also refuses a request body over 16 kB on `/matchmake/` and over 1 MB anywhere else, before it
reaches the server (`deploy/Caddyfile`). A server that browsers reach directly, without Caddy or
another proxy in front (a lab machine, for example), should run with `TRUST_PROXY=loopback` or
`TRUST_PROXY=false`, so that no machine on its network can pose as another address
(`docs/SERVER.md`, "Environment").

**Trying the stack on your own computer**, with Docker Desktop: in `deploy/.env` set `DOMAIN=localhost`
(Caddy then makes its own certificate) and leave `GCS_BUCKET` empty. Then, from the repository:

```sh
(cd deploy && docker compose up -d --build)
npm run smoke -w @river/e2e -- --url https://localhost --insecure --play
(cd deploy && docker compose down)       # add -v to delete the data volume too
```

**The smoke test** is `tests/e2e/smoke/` (`run.ts` lists its options). It needs no server of its own,
so it works against any address: `--url http://localhost:2567` for a server started from the bundle.
