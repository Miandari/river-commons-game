# Putting the game online

This guide puts the game on one small Google Cloud machine in Toronto (`northamerica-northeast2`).
The machine runs the research server (the studies), the public play site (one link anyone can open
to play, `docs/PLAY.md`), or both side by side. You run every command yourself: nothing in this
repository deploys by itself. It takes about an hour the first time.

What runs where:

- **The machine (a VM)** runs Docker Compose (`deploy/compose.yaml`): Caddy, and one or two game
  servers from the same image, built on the machine from this repository. `app` is the research
  server and `play` the play site. Caddy gets an HTTPS certificate for each address by itself,
  renews them, and passes every request and WebSocket on to the right server.
- **The data**: each server writes to a Docker volume of its own on the machine's disk. The
  research server's holds its database, one archive folder per game, and a database backup every
  30 minutes (`docs/DATA.md`). The play site's holds its own database and archive, with no backups,
  and old games are thinned out by themselves (`docs/DATA.md`, "Play data").
- **The bucket** (research only) gets a copy of every research game's archive and of every backup,
  a few seconds after each is made. The server may only add files to it: it cannot read, change or
  delete them.

Commands marked "on your computer" run in a terminal on your own computer, in this repository.
Commands marked "on the VM" run in an SSH session on the machine (step 6 shows how to open one).

## Which sites

You choose in `deploy/.env` (step 8). The steps below say where the sites differ.

| | research only | play only | both |
|---|---|---|---|
| `COMPOSE_PROFILES` | `research` | `play` | `research,play` |
| address | `DOMAIN`, a name of your domain | `PLAY_DOMAIN`, a name of your domain or one made with sslip.io (step 5) | both, different names |
| admin token | `ADMIN_TOKEN` | `PLAY_ADMIN_TOKEN` | both, different tokens |
| config folder | `RESEARCH_CONFIG`, a private folder with your study files (step 7) | none to set: the checkout's `config/` | both |
| bucket and service account (step 3) | yes | no | yes |
| machine (step 2) | e2-medium | e2-small or e2-medium | e2-medium |

The two servers never share anything but the image and Caddy. Each has its own data volume, admin
pages and token, and each checks and reads only its own files (`SITE` in `compose.yaml`), so a
mistake in `config/play/` can never stop a study, and a play crash restarts only the play site.
The play site may use at most half a CPU and has a quarter of the research server's CPU weight, so
when both are busy the research games get the CPU first.

**Real study files stay private.** This repository is public. A study file holds its completion
codes (Prolific) or its credit link (SONA), and with them anyone could claim pay or credit without
taking part. So real study files never go in the repository, not even in a commit you take back
later. They live in a folder of their own: on your computer outside the checkout, and on the VM in
the folder `RESEARCH_CONFIG` names (step 7). The repository's `config/` keeps only the examples.
The research address is no secret either (certificate logs list every name that has a
certificate), so keep only the studies in use in that folder, and `local-test` paused outside
testing (step 10).

## What you need

- A Google Cloud account that can create projects and link them to a billing account.
- The Google Cloud CLI on your computer (https://cloud.google.com/sdk/docs/install), signed in with
  `gcloud auth login`.
- **Research:** a domain name where you can add a DNS record, for example a subdomain your
  university's IT gives you. Participants see it in the address bar, so choose a neutral one such
  as `orchard.yourlab.example.edu`, not one that says what is being studied.
  **Play:** a domain is not needed. Without one, the play site's address is made from the machine's
  address with sslip.io (step 5), and it can move to a domain of your own later.
- A checkout of this repository on your computer
  (`git clone https://github.com/Miandari/river-commons-game`), with Node 22 for the checks in
  step 10 (`npm ci` once in the checkout). For research, your study files in a folder of their own,
  outside the checkout.

## The names used below

Run this on your computer and keep the terminal open; every later command uses these names. Project
and bucket names must be unique across all of Google Cloud, so add something of your own.

```sh
PROJECT_ID=orchard-game-2027             # small letters, digits and -, 6 to 30 characters
REGION=northamerica-northeast2           # Toronto
ZONE=northamerica-northeast2-a
VM=orchard-game
MACHINE=e2-medium                        # or e2-small for the play site alone (step 2)
BUCKET=orchard-game-data-2027            # research
SA=orchard-game                          # research: the VM's service account
SA_EMAIL=$SA@$PROJECT_ID.iam.gserviceaccount.com
DOMAIN=orchard.yourlab.example.edu       # research
PLAY_DOMAIN=play.yourlab.example.edu     # play; with no domain, set it in step 5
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
the amount. Use the billing account's currency (for example `80CAD`). Keep it for a public play
site in particular: its cap limits how many games run at once, not how many are played in a month,
and traffic is the cost that grows with visitors (step 2).

```sh
gcloud services enable billingbudgets.googleapis.com
gcloud billing budgets create --billing-account=ACCOUNT_ID --display-name="Orchard game" \
  --budget-amount=60USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 \
  --filter-projects=projects/$PROJECT_ID
```

## 2. Choosing the machine

For the research site, alone or with the play site, use an **e2-medium**: 2 virtual CPUs (shared,
1 on average) and 4 GB of memory.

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

**The play site** runs at most 10 games with people in them at once, and 15 in all
(`config/play/play.yaml`, "The play site's capacity" below). At that cap it used 0.08 CPU seconds a
second on a laptop core, and 0.19 while many games started together. A VM's virtual CPU is slower
than a laptop core, but however many people come, the play container uses half a CPU at most. For
the play site alone an **e2-small** should be enough, at about half the price; the image build takes
longer on it, and an e2-medium leaves room to add the research site later without a change. None of
this was measured on a VM: check it there ("The play site's capacity", below).

The disk: 30 GB. Each five-minute research game of four adds about 2 MB to the database, and the
server keeps its 48 newest backups on the disk (each about a fifth of the database). 300 games come
to about 0.6 GB of database and up to 6 GB of backups, next to about 3 GB for Debian and Docker. The
play site keeps the full record of at most 3,000 games (about 1.2 MB each, so about 3.6 GB), and
starts no new game while the disk has less than 5 GB free.

What it costs, roughly, in US dollars in Toronto (prices change; check
https://cloud.google.com/products/calculator):

| item | about a month |
|---|---|
| e2-medium VM, running all month | 27 (e2-small: 14; e2-standard-2: 54) |
| 30 GB balanced disk | 3 |
| static IPv4 address, in use | 4 (an address kept while no VM uses it costs 7) |
| bucket (research): archives and 30 days of backups | under 5 for a few hundred games |
| traffic (about 20 MB a person and game) | 2 for 1000 participants or play games |
| nightly disk snapshots, 14 days (optional, step 4) | about 1 |

So about US$35 to 45 a month while it runs, or about US$22 for the play site alone on an e2-small,
plus its traffic. A stopped VM costs only its disk and address.

## 3. The bucket and the server's account

Research only. For the play site alone, skip this step: the play site uploads nothing.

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

Note the address: the addresses people open point to it (step 5). Keeping it reserved means it
never changes, also if the VM has to be made again.

Open ports 80 and 443 to the machines tagged `orchard-game-web`. Caddy needs port 80 to get and renew
its certificates, and sends visitors on to HTTPS there.

```sh
gcloud compute firewall-rules create orchard-game-web --network=default --direction=INGRESS \
  --action=ALLOW --rules=tcp:80,tcp:443 --source-ranges=0.0.0.0/0 --target-tags=orchard-game-web
```

Make the VM. With the research site (alone or with the play site), attach the service account:

```sh
gcloud compute instances create $VM --zone=$ZONE --machine-type=$MACHINE \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-balanced \
  --address=orchard-game-ip --tags=orchard-game-web \
  --service-account=$SA_EMAIL --scopes=cloud-platform \
  --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
  --deletion-protection
```

For the play site alone, use the same command with `--no-service-account --no-scopes` in place of
`--service-account=$SA_EMAIL --scopes=cloud-platform`: the play site needs no access to Google
Cloud. To add the research site later, go through step 3, then stop the VM, give it the account
(the `set-service-account` line in step 16) and start it again.

- `--scopes=cloud-platform` is needed for research: without it the VM gets read-only access to
  Cloud Storage and every upload fails with "insufficient scopes". The service account's single
  role still limits what it can do.
- `--deletion-protection` stops the VM, and with it the disk and its data, from being deleted by
  mistake.
- New projects have a network called `default` that lets SSH in. If yours does not (some
  organisations turn it off), ask your IT, or make one with
  `gcloud compute networks create default --subnet-mode=auto` and a firewall rule for tcp:22.

Optional, recommended: a snapshot of the whole disk every night, kept 14 days. If the VM breaks, a
copy of it comes back from the newest snapshot in a few minutes (step 15). It is also the only copy
of the play site's data. The start time is UTC.

```sh
gcloud compute resource-policies create snapshot-schedule orchard-game-nightly --region=$REGION \
  --daily-schedule --start-time=07:00 --max-retention-days=14 --storage-location=$REGION
gcloud compute disks add-resource-policies $VM --zone=$ZONE --resource-policies=orchard-game-nightly
```

## 5. The addresses

**Research** (`DOMAIN`). At the service that manages your domain, add one record:

| type | name | value | TTL |
|---|---|---|---|
| A | your domain, e.g. `orchard.yourlab.example.edu` | the address from step 4 | 300 |

**Play** (`PLAY_DOMAIN`), with a domain of your own: one more A record, for a name such as
`play.yourlab.example.edu`, to the same address. It must differ from `DOMAIN`.

**Play without a domain**: no record is needed. The play site's address is the VM's address with
dashes for the dots, then `.sslip.io`. On your computer:

```sh
PLAY_DOMAIN=$(gcloud compute addresses describe orchard-game-ip --region=$REGION --format="value(address)" | tr . -).sslip.io
echo $PLAY_DOMAIN                        # for example 34-120-1-2.sslip.io for 34.120.1.2
```

sslip.io is a free public name service: it answers every name with an address in it with that
address, so `34-120-1-2.sslip.io` leads to `34.120.1.2`. Let's Encrypt gives certificates for these
names as for any other, so Caddy gets one by itself. Two things to know. The name works only while
sslip.io does. And all users of sslip.io share one Let's Encrypt limit; it is very large, but if
Caddy's log says the limit was reached, use `.nip.io` in place of `.sslip.io` (the same service
under another name). A domain of your own has neither problem, and the play site can move to one
later ("Moving the play site to a domain of your own", below). A research study should use a domain
of your own from the start: its links go to the platform and cannot change during a study.

Add only A records, never an AAAA record (IPv6). The VM has no IPv6 address, and over IPv6 the play
site's limits count each network (a /64) as one address, and one person can have many of them. An
sslip.io name of an IPv4 address has no AAAA record.

Then wait until your computer finds each name you use:

```sh
dig +short $DOMAIN          # or: nslookup $DOMAIN
dig +short $PLAY_DOMAIN
```

Each must print the address from step 4 before you start Caddy in step 9. Let's Encrypt checks the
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
`docker compose version` should say v2.20 or later (the compose file needs it).

Debian installs its own security updates by itself. Docker's packages are not updated by
themselves, so Docker never restarts the game in the middle of a session. Update Docker, and reboot
for a new kernel, between sessions only (step 13).

## 7. The code on the VM

The VM holds a checkout of this repository in `~/orchard`, and builds the image from it (step 9),
so no image registry is needed. On the VM:

```sh
git clone https://github.com/Miandari/river-commons-game ~/orchard
```

The repository is public, so the VM needs no key. To deploy a commit you have not pushed, copy it
from your computer instead:

```sh
# on your computer, in the repository
git archive --format=tar.gz --prefix=orchard/ -o /tmp/orchard.tar.gz HEAD
gcloud compute scp /tmp/orchard.tar.gz $VM:~ --zone=$ZONE
# on the VM
tar -xzf ~/orchard.tar.gz -C ~
```

**Play: its files** are in the checkout's `config/`: `config/play/` and the shared `config/maps/`
and `config/bots/`. They hold nothing secret, so there is nothing more to copy. Change them in the
repository, and pull (step 12).

**Research: the study files** go in a private folder, never in the checkout (see "Real study files
stay private"). Make it once on your computer, outside the checkout, from the checkout's `config/`,
which has the conditions, maps and examples to start from:

```sh
# on your computer, in the repository
cp -r config ../study-config
```

Put your study files in `../study-config/studies/` and the approved consent text in
`../study-config/content/`, and delete the example studies you will not use (keep `local-test` for
step 10). Check the folder as the research server will:

```sh
SITE=research npm run validate -- --config ../study-config
```

Then copy it to the VM, and note where it is there:

```sh
gcloud compute scp --recurse ../study-config $VM:~ --zone=$ZONE
gcloud compute ssh $VM --zone=$ZONE --command='echo ~/study-config'    # for RESEARCH_CONFIG in step 8
```

Keep this folder safe (for example in a private repository of its own, or with your study's
records): it is the only full copy of the study as it ran. A copy on the VM keeps files you delete
on your computer, so delete them on the VM too.

## 8. The settings

On the VM:

```sh
cd ~/orchard/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 24                     # a new admin token: copy it (once per site)
nano .env
```

Fill in, for every arrangement, `COMPOSE_PROFILES` (`research`, `play` or `research,play`).
`ACME_EMAIL` is optional: an address for the Let's Encrypt account, or empty for none; certificates
are issued and renewed the same way. Then for each site you run:

- **Research:** `DOMAIN`, `ADMIN_TOKEN` (a token you just made), `RESEARCH_CONFIG` (the folder
  from step 7, as the absolute path it printed), `GCS_BUCKET` (the bucket from step 3) and
  `GCS_PREFIX` (a folder for this server's files, such as `pilot-2027`).
- **Play:** `PLAY_DOMAIN` (from step 5) and `PLAY_ADMIN_TOKEN` (another token, so that one that
  leaks opens one site only).

Each setting is explained in the file; leave the others empty or as they are. An admin token may
use only letters, digits and `. _ ~ + / = -`, at least 16 of them; `openssl rand -hex 24` always
gives a valid one, and the server refuses to start with an invalid one and says why. Keep the admin
tokens in your password manager: they open the admin pages and the data.

If a study lists a condition whose game lasts longer than 6 minutes (several or longer rounds), raise
`DRAIN_SECONDS` to at least its whole length (every round's countdown and play, and the breaks) and
`STOP_GRACE_PERIOD` to at least `DRAIN_SECONDS` plus 60 seconds; see step 13. The server warns at
start about each condition longer than `DRAIN_SECONDS`. These two are the research server's; the
play site's are set in `compose.yaml` (200 seconds, for its 3-minute games).

The research server's container may use at most `APP_MEMORY_MB` (1024) of memory, with Node's heap
at `APP_HEAP_MB` (768). The play site's may use `PLAY_MEMORY_MB` (768), heap `PLAY_HEAP_MB` (576),
and `PLAY_CPUS` (half a CPU). A server that grows past them is restarted by Docker on its own, and
Caddy, the other server and the machine are not touched; games running then are recovered as
interrupted (step 15). The load test's 50 games at once used about 150 MB, so the defaults leave
plenty of room.

## 9. Start

On the VM, in `~/orchard/deploy`:

```sh
docker compose build                     # makes the image; a few minutes the first time
docker compose run --rm --no-deps app node apps/server/dist/cli/validate.js     # research
docker compose run --rm --no-deps play node apps/server/dist/cli/validate.js    # play
docker compose run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose up -d
docker compose ps
```

- The `run` lines check the files and the Caddy settings before anything starts. Run the line of
  each site you run. Each checks only its own site's files: research the study files in
  `RESEARCH_CONFIG`, play `config/play/` and the maps it uses ("Play site: 2 rules, 6 groups.").
  Each must end with "No problems found." (warnings, such as the placeholder consent text, are
  listed above it).
- After `up -d`, `docker compose ps` should show `app` and `play` (those you run) as `healthy`
  within a minute, and `caddy` as `running`.
- `docker compose logs app` shows the study links, with your domain; `docker compose logs play`
  shows "Play site: https://<PLAY_DOMAIN>/". `docker compose logs caddy` should say "certificate
  obtained successfully" for each address within a minute.

From now on the containers start by themselves when the VM starts.

## 10. Check that it works

On your computer, in the repository. The smoke test checks everything a browser needs, without
changing anything, so it is safe at any time, also during a session. It reads the admin token from
`SMOKE_ADMIN_TOKEN`; `read -rs` takes it without showing it or keeping it in the shell's history.

**Research:**

```sh
read -rs SMOKE_ADMIN_TOKEN && export SMOKE_ADMIN_TOKEN     # paste the research admin token, then Enter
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

**Play:**

```sh
read -rs SMOKE_ADMIN_TOKEN && export SMOKE_ADMIN_TOKEN     # paste the play admin token, then Enter
npm run smoke -w @river/e2e -- --url https://$PLAY_DOMAIN --play-site
```

| line | what it checks |
|---|---|
| health | the play site answers, and is taking players |
| landing | `/` and invite links (`/j/<code>`) are the play page, with the play file's `name` as its title, and `/admin` the admin page |
| link preview | the page's description and preview tags name the site and use whole addresses on `PLAY_DOMAIN` (from `PUBLIC_URL`), and the picture they name is there, 1200 by 630 |
| headers | the security headers, once each, and a Content-Security-Policy that names `PLAY_DOMAIN` |
| assets | the game's files are cached for a year and compressed |
| certificate, http | the certificate is valid, and port 80 sends people on to HTTPS |
| visit | the play site's name, its rules (with the oranges at the start) and groups of computer players, as the first page gets them |
| websocket | a WebSocket goes through Caddy to the play site and back |
| play, play data | with the admin token: open or paused, the games running against the cap, the lobbies, the guards, and the data kept |

`--play-site --solo` also plays one game with computer players in a scripted browser (it needs
Chromium for Playwright too), leaves it after a few seconds, and checks that the play database
saved it. That game counts in the play site's numbers, so run it once after a deploy, not over and
over. Then open `https://<PLAY_DOMAIN>/` yourself: play a game with computer players, and make a
group of friends in one window and join it from another.

## 11. Running a study

- The study links are in the server's log: `docker compose logs app | grep "Study link"`. For
  Prolific they carry the `{{%PROLIFIC_PID%}}` placeholders to paste into Prolific as they are.
- Publish on the platform only after the checks in step 10 pass.
- During a session, the admin pages show the queues, the games (you can watch one) and the
  sessions. The data can be downloaded there at any time (the export, `docs/DATA.md`).
- With the play site on the same machine, nothing needs to change for a session: its CPU cap
  keeps it out of the way. Pausing play for a big session is a choice, one press ("Pausing and
  stopping play", below). Do not download play data during a session.
- The checklist for before, during and after a study is `docs/STUDY-DAY.md`; the platforms'
  settings are in `docs/PLATFORMS.md`.

## 12. Changing the files

A server reads its config folder when it starts, so a change needs a restart, and a restart should
wait for a quiet moment (step 13). Each container gets its folder read-only, so no new image is
needed.

**Study files** (in your private folder, `RESEARCH_CONFIG`):

1. Change them in your copy on your computer, and check them:
   `SITE=research npm run validate -- --config ../study-config`
2. Copy them to the VM: `gcloud compute scp --recurse ../study-config $VM:~ --zone=$ZONE`
3. On the VM, check them: `cd ~/orchard/deploy && docker compose run --rm --no-deps app node apps/server/dist/cli/validate.js`
4. Restart when no game is running (steps 2 to 4 of step 13): `docker compose restart app`

Once a study has started, add a new condition file rather than changing one in use: each game keeps
the exact settings it was played with, but a changed file makes later games differ from earlier ones
under the same name. What a restart does to people already in, and what a changed study file means
for them, is in `docs/CONFIG.md`, "Changing files during a study".

**Play files** (`config/play/`, in the repository):

1. Change them in the repository on your computer, run `npm run validate`, and commit and push.
2. On the VM: `cd ~/orchard && git pull`
3. Check them: `cd deploy && docker compose run --rm --no-deps play node apps/server/dist/cli/validate.js`
4. Restart at a quiet hour: `docker compose restart play` ("Updating the play site" in step 13).

`config/maps/` and `config/bots/` are shared: a change there reaches the research server too at its
next restart, unless `RESEARCH_CONFIG` is a folder of its own, as it should be for a study.

## 13. Updating safely

When a server stops (an update, a restart, `docker compose stop`), it turns new people away at
once and lets running games finish. For the research server that is up to `DRAIN_SECONDS` (6
minutes). A game still running after that is stopped, and its players get the study's
`onInterrupted` outcome. A default game lasts 305 seconds and `two-rounds` 325; for a condition with
more or longer rounds, `DRAIN_SECONDS` must be at least its longest game and `STOP_GRACE_PERIOD` at
least `DRAIN_SECONDS` plus 60 seconds (step 8). Meanwhile new participants see "Not open right
now", for as long as the drain lasts, so deploy between sessions. Everyone else (reading the
instructions, waiting, answering the questions after) carries on when the server is back, after a
pause of about 10 to 20 seconds. So update when no game is running:

1. Get the new code and build the new image. The running servers are not touched, but the build
   keeps the CPU busy for a minute or two, so do it when few or no games are running.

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

   This restarts every server whose image changed, the play site too. Then run the first check of
   step 10 on your computer.
6. Resume the study in the admin pages, then on the platform.

If the new version is wrong, go back to the one before, without building:

```sh
docker tag river-game:previous river-game && docker compose up -d
```

**Updating the play site** is the same without the platform: steps 1 and 5, with the play
site's validate line (step 9). Its running games finish first (up to 200 seconds) while new ones
are refused with "The game is being updated". Lobbies with no game running close at once; their
members see that the site was updated and can make a new one. So update at a quiet hour; the play
site's admin overview shows what is running. With both sites on the machine, `docker compose up -d
play` in step 5 restarts the play site alone, and the research server keeps the image it runs until
its own update. The build in step 1 is not held to the play site's share of the CPU, so build
between study sessions.

**A change to `deploy/Caddyfile` or Caddy's settings** (`DOMAIN`, `PLAY_DOMAIN`, `PLAY_OLD_DOMAIN`,
`ACME_EMAIL`): `docker compose up -d` recreates Caddy when its settings changed; after a pull that
changed only the Caddyfile, run `docker compose restart caddy`. Either drops every open connection
for a moment (games in progress reconnect by themselves), so do it between research sessions.

**Changing the machine size, updating Docker, rebooting.** These stop the servers with little time
to let games finish, so do them only when no participants are in (steps 2 to 4, and wait a while).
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
| the research database (`river.sqlite`) | the Docker volume `river_data` | always |
| one archive per research game (`archive/<game_id>/`: events, positions, settings) | the volume, and the bucket under `<GCS_PREFIX>/archive/` | always |
| a research database backup every `BACKUP_MINUTES` (30) when something changed | the volume (`backups/`, the newest 48), and the bucket under `<GCS_PREFIX>/backups/` | 30 days in the bucket |
| the play site's database and archive | the Docker volume `river_play_data` only; no backups, no bucket | full records for 30 days or the newest 3,000 games, then the summary rows (`docs/DATA.md`, "Play data") |
| a snapshot of the whole disk (if you set it up in step 4) | Compute Engine | 14 days |

The answers to the questions, and who took part, are only in the research database and its
backups. The game archives in the bucket hold every research game's events and positions, also for
games after the last backup. So losing the VM's disk loses at most the last `BACKUP_MINUTES` of
answers. Lower it (for example to 10) during sessions if that matters more than the space the
backups take. The play site's data is not research data: without a snapshot, losing the disk loses
it, which is accepted.

To list the backups on the VM: `docker compose exec app ls -l /data/backups` (names are UTC times).

**Restoring a backup on the same VM** takes the research database back to the time of the backup.
Do it only when nobody is in. Games played after the backup stay in the bucket, but the restored
database does not know them, so game numbers start again after the last game in the backup. To keep
their old and new archives apart, set a new prefix before you start again. On the VM, in
`~/orchard/deploy`:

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
`onInterrupted` outcome (on the play site, a result that says the game had to stop). Google moves e2
VMs to other hardware while they run during its maintenance, so that rarely happens.

If the VM cannot be used any more, make a new one with the same name and address, in one of two
ways, and then (research) bring in the newest backup from the bucket. Everything runs on your
computer unless it says otherwise.

If the old VM still exists, it holds the name and the address. Delete it, but keep its disk, so
nothing on it is lost:

```sh
gcloud compute instances update $VM --zone=$ZONE --no-deletion-protection
gcloud compute instances delete $VM --zone=$ZONE --keep-disks=boot
```

**A. From the newest snapshot (step 4).** The new VM comes back with the code, the settings,
Docker, the certificates and the data of both sites as they were at the snapshot, and starts the
game by itself. For the play site alone, use `--no-service-account --no-scopes` in place of the
service account line, as in step 4:

```sh
gcloud compute snapshots list --filter="sourceDisk~$VM"
gcloud compute disks create $VM-restored --zone=$ZONE --source-snapshot=<snapshot name> --type=pd-balanced
gcloud compute instances create $VM --zone=$ZONE --machine-type=$MACHINE \
  --disk=name=$VM-restored,boot=yes,auto-delete=no \
  --address=orchard-game-ip --tags=orchard-game-web \
  --service-account=$SA_EMAIL --scopes=cloud-platform --deletion-protection
gcloud compute disks add-resource-policies $VM-restored --zone=$ZONE --resource-policies=orchard-game-nightly
```

**B. Without snapshots**, make the VM and set it up again: steps 4 and 6 to 9 (with the private
study folder copied again in step 7), but stop after `docker compose build`, before anything
starts. The play site starts with no data, which is all it loses.

**Then, either way, the newest research backup.** The bucket's newest backup is at most
`BACKUP_MINUTES` old, newer than any snapshot. The VM's account cannot read the bucket, so download
it with your own account and copy it to the VM:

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

The address and the DNS records stay the same, so participants' links and the posted play link
keep working. If the zone (`northamerica-northeast2-a`) itself is down, use `-b` or `-c`: the
address works in any zone of the region.

Keep a copy of `deploy/.env` (or at least the admin tokens) off the VM, so a new VM can be set up
with the same settings.

## 16. Logs, and what to look at when something is wrong

On the VM, in `~/orchard/deploy` (times are UTC):

```sh
docker compose ps                        # is everything up and healthy
docker compose logs --tail=200 app       # the research server: starts, games, uploads, problems
docker compose logs --tail=200 play      # the play site: starts, games, the limits it reached
docker compose logs -f app               # the same, as it happens (Ctrl-C to stop)
docker compose logs --since=1h caddy     # certificates, and requests a server could not answer
docker stats --no-stream                 # each container's CPU and memory now
df -h / && docker system df              # disk space
```

Each container keeps its log in files of at most 10 MB, the newest 5. No log holds participant ids
or game codes: Caddy keeps no list of requests, and leaves the query string, invite codes, the
referrer and the play site's game token out of its error lines.

| what you see | what to do |
|---|---|
| `app` or `play` is not `healthy` | `docker compose logs app` (or `play`): a problem in the files or settings is written there in plain words |
| the log says "PUBLIC_URL: must be a full web address" | `DOMAIN` (research) or `PLAY_DOMAIN` (play) is empty in `deploy/.env` |
| the log says "ADMIN_TOKEN: is required when NODE_ENV is production" | `ADMIN_TOKEN` (research) or `PLAY_ADMIN_TOKEN` (play) is empty in `deploy/.env` |
| "This database belongs to the play site" or "This database holds research sessions" | a server was given the other site's volume (a changed `compose.yaml`): put `compose.yaml` back (`git checkout deploy/compose.yaml`). The server refused it before writing anything |
| a container you did not expect, or one missing | `COMPOSE_PROFILES` in `deploy/.env` names the sites that run |
| the browser says the certificate is not valid | `docker compose logs caddy`: the DNS record must point to the address, and ports 80 and 443 must be open (step 4). For sslip.io, see step 5 |
| the smoke test's `bucket` line fails with "insufficient scopes" | the VM was made without `--scopes=cloud-platform`: stop it, run `gcloud compute instances set-service-account $VM --zone=$ZONE --service-account=$SA_EMAIL --scopes=cloud-platform`, start it |
| `bucket` fails with "does not have storage.objects.create access" | the role from step 3 is missing on the bucket |
| uploads failed for a while | nothing: every file waits in the server's list and is tried again, for as long as it takes |
| play visitors see "Lots of games are running" often | the play site is at its cap: "The play site's capacity", below |
| the disk is nearly full | The research server skips database backups while the free space is under about 2.5 times the database (one warning in its log, "Skipped the database backup"), and `https://$DOMAIN/api/health` with the admin token shows the free space (`disk.low` is true under twice the database). The play site starts no new game under 5 GB free. `docker builder prune` removes old build files, and backups already in the bucket can go from `/data/backups`. For a bigger disk, `gcloud compute disks resize $VM --zone=$ZONE --size=50GB`, then reboot the VM between sessions: Debian grows the file system when it starts |

## 17. At the end of the study

Download the export with the private files from the admin pages and keep it apart from the rest
(`docs/DATA.md`). Copy what you want to keep from the bucket (`gcloud storage cp -r`). With the
play site still wanted, take the research site off the machine and keep the rest: in
`deploy/.env` remove `research` from `COMPOSE_PROFILES` and empty `DOMAIN`, then run
`docker compose stop app && docker compose up -d`. Otherwise, on your computer, stop paying for the
VM, its disk and its address:

```sh
gcloud compute instances update $VM --zone=$ZONE --no-deletion-protection
gcloud compute instances delete $VM --zone=$ZONE
gcloud compute addresses delete orchard-game-ip --region=$REGION
```

The bucket and its files stay until you delete them.

## The play site

### The link to post

`https://<PLAY_DOMAIN>/`, for example `https://34-120-1-2.sslip.io/`. It is the only address to
post; the research address is never part of it. Before you post it:

- Read the notice on its first page. It says what is recorded and for how long, and its words are
  a draft (`notice` in `config/play/play.yaml`, `docs/PLAY.md` section 8). Decide the final words,
  and check with your institution whether anything more is needed.
- Do not post it where you recruit for studies: people who know the game may then take part
  (`docs/PLAY.md`, open question 4).
- The game needs a keyboard. Someone on a phone gets a page that says so, with a button to copy
  the link for a computer (or send it with the phone's share sheet).
- Its name ("Clean Up"), the credit line on its first page, the notice's link ("About this
  project") and the sentence of its link preview are in `config/play/play.yaml` (`name`, `credit`,
  `notice.link`, `description`). A link to it pasted into a chat or a post shows that name and
  sentence with a picture of the field (`docs/PLAY.md`, "Link previews"); the picture's address is
  made from the play service's `PUBLIC_URL` (`https://${PLAY_DOMAIN}` in `deploy/compose.yaml`), so
  check a preview once the site runs under its final name. The pages stay out of search engines
  (`noindex`).
- To link to it from your own website, use the same address, `https://<PLAY_DOMAIN>/`.

### The play site's capacity

What holds the play site back, so that it stays quick for those who play and never slows research:

| setting | where | default | what it does |
|---|---|---|---|
| `limits.games` | `config/play/play.yaml` | 10 | play games at once with a person playing (a key press in the last minute), or started in the last 10 s |
| `limits.allGames` | `config/play/play.yaml` | 15 | play games at once, counting those nobody plays any more (they stop after a minute) |
| `limits.lobbies` | `config/play/play.yaml` | 500 | groups of friends open at once |
| `limits.loopDelayMs` | `config/play/play.yaml` | 40 | no new game while the play site's event loop is this late (the slowest 1% over 10 s) |
| `limits.minFreeMegabytes` | `config/play/play.yaml` | 5000 | no new game while the disk has less free space |
| `limits.perAddress` | `config/play/play.yaml` | 3 games, 8 lobbies, ... | each address's share (`docs/PLAY.md` section 7) |
| `PLAY_CPUS` | `deploy/.env` | 0.5 | the most CPU the play container may use |
| `cpu_shares` | `deploy/compose.yaml` | 256 | its weight when both servers want the CPU (research has 1024) |
| `PLAY_MEMORY_MB`, `PLAY_HEAP_MB` | `deploy/.env` | 768, 576 | its memory and Node's heap; past them Docker restarts the play site alone |
| `DRAIN_SECONDS`, `stop_grace_period` | `deploy/compose.yaml` | 200, 260 s | how long a restart lets play games finish, and how long Docker waits |

When a limit is reached, new players see "Lots of games are running" (or "Many games from your
network") with Try again and a practice round, and the games already running go on. Each play game
has at most 4 people, so 10 games is 10 to 40 people playing at once.

The half CPU and the 40 ms are estimates; check them on the VM before raising the cap. While people
play, look at the play site's admin overview (`https://<PLAY_DOMAIN>/admin`): its Play site card
shows the games against the cap, the loop delay and the games refused today with the reason ("the
server is slow" means the loop delay guard). On the VM, `docker stats --no-stream` shows the play
container's CPU against its half, and this shows how often Docker held it back for using more:

```sh
docker compose exec play cat /sys/fs/cgroup/cpu.stat     # nr_throttled and throttled_usec grow when the cap bites
```

If the loop delay often passes 40 ms while the CPU sits at the cap, the cap is too tight for the
games allowed: lower `limits.games`, or on a machine with the play site alone raise `PLAY_CPUS`
(to 1, say). Beside the research server keep `PLAY_CPUS` at 0.5. A change to `play.yaml` needs a
restart of the play site (step 12); a change to `deploy/.env` needs `docker compose up -d play`.

### Pausing and stopping play

- **Pause play**, for a big study session say: in the play site's admin pages, press Pause on the
  `play` card. Running games finish; new visitors see "Play is closed for now", and the page checks
  again by itself. Resume opens it again. No restart.
- **Stop the play site**: `docker compose stop play` (its games finish first, up to 200 seconds).
  It stays stopped after a reboot. `docker compose start play` starts it again. To keep it off for
  good, also remove `play` from `COMPOSE_PROFILES`, so a later `docker compose up -d` leaves it.

### Moving the play site to a domain of your own

1. Add an A record for the new name (for example `play.yourlab.example.edu`) to the VM's address,
   and wait until `dig +short` prints it (step 5).
2. In `deploy/.env`, set `PLAY_OLD_DOMAIN` to the address you posted (`34-120-1-2.sslip.io`) and
   `PLAY_DOMAIN` to the new name.
3. At a quiet hour, between research sessions: `docker compose up -d`. This restarts the play site
   with its new address (its games finish first) and Caddy, which gets a certificate for the new
   name.
4. Run the play smoke test of step 10 with the new address.

Links to the old address, invite links too, now go on to the same page at the new one, so what you
posted keeps working. A browser keeps its place per address, so someone in a lobby at that moment
starts again. Keep `PLAY_OLD_DOMAIN` for as long as the old link is around.

### Its data

The play site's games are in its own database, in the volume `river_play_data`, and never in the
research data, exports or backups (`docs/DATA.md`, "Play data"). It keeps no names and no
addresses. To look at it, use the play site's admin pages (Download on the `play` card), or the
command line, which writes into the volume and then copies the folder out:

```sh
docker compose exec play node apps/server/dist/cli/export.js --study play --out /data/export-play
docker compose cp play:/data/export-play ./export-play
```

The export runs inside the play site and takes some of its CPU, so do it when few people play and
not during a research session.

## For developers

**The image** (`Dockerfile`) is built in three stages, from Node 22 on Debian slim:

1. `build`: `npm ci`, then `npm run build` (the client with Vite, the server with esbuild).
2. `deps`: only the packages the server bundle imports at run time, at the lockfile's versions,
   installed with `npm ci --omit=dev`. `deploy/runtime-deps.mjs` reads the bundle's imports and
   writes their package.json and lockfile from the repository's lockfile. `npm ci --omit=dev -w
   @river/server` would also install the `colyseus` package, which `apps/server/package.json` lists
   but the bundle never imports, and with it uWebSockets.js, Vite and TypeScript: about 180 MB
   more.
3. The runtime: `node_modules` from `deps`, `apps/server/dist`, `apps/client/dist` and `config/`, as
   the user `node`. `CONFIG_DIR`, `DATA_DIR` and `CLIENT_DIR` are set; `/data` is the only folder
   the server may write. A health check calls `/api/health` every 30 seconds. Node is the main
   process (with compose's `init: true` in front), so `docker stop` sends it SIGTERM and the drain
   runs.

**The compose file** (`deploy/compose.yaml`) has one service per site, each under a profile of its
name (`research` for `app`, `play` for `play`), both from the image `river-game`, each with `SITE`
set so that its server and its validate step read only its own files. Compose cannot require a
setting for one profile only, so the servers check their own `PUBLIC_URL` and `ADMIN_TOKEN`.
Caddy has no profile. A Caddyfile cannot leave a site out, so `compose.yaml` gives a site with no
hostname an address nobody can reach (plain HTTP on a container port that is not published). Check
the file with `docker compose config` in `deploy/` (with a `.env`; it needs no Docker daemon). The
tests of the deploy files, `node --import tsx --test deploy/test/*.test.mjs` (part of `npm run
check`), check `runtime-deps.mjs` and what keeps the sites apart: profiles, `SITE`, volumes, the
play site's caps, every setting listed in `.env.example`, the Caddy sites and its log filter.

**Behind Caddy**, each server takes the visitor's address from `X-Forwarded-For` when the request
comes from a private address (`TRUST_PROXY`, by default `loopback, linklocal, uniquelocal`), as
Caddy's does on the compose network. Caddy sets that header itself and ignores one sent by a
browser, so the rate limits and the admin lockout count each visitor's own address. Caddy also
refuses a request body over 16 kB on `/matchmake/` and over 1 MB anywhere else, before it reaches
either server (`deploy/Caddyfile`). A server that browsers reach directly, without Caddy or another
proxy in front (a lab machine, for example), should run with `TRUST_PROXY=loopback` or
`TRUST_PROXY=false`, so that no machine on its network can pose as another address
(`docs/SERVER.md`, "Environment").

**Trying the stack on your own computer**, with Docker Desktop: in `deploy/.env` set
`COMPOSE_PROFILES=research` and `DOMAIN=localhost` (Caddy then makes its own certificate), with an
`ADMIN_TOKEN`, and leave `GCS_BUCKET` empty. Then, from the repository:

```sh
(cd deploy && docker compose up -d --build)
npm run smoke -w @river/e2e -- --url https://localhost --insecure --play
(cd deploy && docker compose down)       # add -v to delete the data volumes too
```

For the play site, set `COMPOSE_PROFILES=play`, `PLAY_DOMAIN=localhost` and a `PLAY_ADMIN_TOKEN`,
and leave `DOMAIN` empty. Its check:

```sh
npm run smoke -w @river/e2e -- --url https://localhost --insecure --play-site --solo
```

**The smoke test** is `tests/e2e/smoke/` (`run.ts` lists its options). It needs no server of its own,
so it works against any address: `--url http://localhost:2567` for a server started from the bundle,
with `--play-site` for one started with `SITE=play`.
