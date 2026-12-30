# Folder Gumbo

**Self-hosted file storage: sign in, upload, sort into folders, and download a whole
folder as a ZIP.** A Next.js app and an Express API over any S3-compatible store.

[![CI](https://github.com/pritam-ago/filesystem/actions/workflows/ci.yml/badge.svg)](https://github.com/pritam-ago/filesystem/actions/workflows/ci.yml)
[![License: ISC](https://img.shields.io/badge/license-ISC-blue)](LICENSE)

![A folder of files in grid view, with thumbnails for the images](docs/grid.png)

## What it does

- **Separate accounts.** Each account sees and changes only its own files.
- **Large uploads.** The browser sends files in 5 MB parts, using S3 multipart upload.
- **Folders.** Create, rename, delete, or download one as a ZIP with its subfolders intact.
- **Thumbnails** for images, plus videos if `ffmpeg` is installed on the server and PDFs
  if `pdftoppm` is.
- **Grid and list views**, on desktop and phone. Light or dark follows your system.

There is no hosted demo. It runs on your machine with Docker, no cloud account needed.

## Run it

You need Node.js 22 (see `.nvmrc`), pnpm 10.7 or newer (`corepack enable`), and Docker.

```bash
git clone https://github.com/pritam-ago/filesystem.git
cd filesystem
docker compose up -d        # storage on 9000, MongoDB on 27017
```

**The API**, in one terminal:

```bash
cd server
sed "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env.example > .env
pnpm install && pnpm dev    # http://localhost:3000
```

`JWT_SECRET` signs sign-in tokens and is the only value without a default. On Windows,
copy `.env.example` to `.env` and paste in any long random string.

**The web app**, in another:

```bash
cd client
cp .env.example .env.local
pnpm install && pnpm dev    # http://localhost:5000
```

Open **http://localhost:5000** and sign up.

### If something goes wrong

| Symptom | Cause |
| --- | --- |
| `Missing required environment variable(s): JWT_SECRET` | `server/.env` is missing or has no secret. |
| `Failed to connect to MongoDB` | `docker compose up -d` was not run, or `MONGODB_URI` has the wrong port. |
| Port 27017 is taken | `MONGO_PORT=27018 docker compose up -d`, then use 27018 in `MONGODB_URI`. |
| CORS errors in the browser | The web app's address is not in `CORS_ORIGINS` in `server/.env`. |
| `createbucket` shows `Exited (0)` | That is success. It creates the bucket and stops. |

You can browse the raw objects at http://127.0.0.1:9001 (`rustfsadmin` / `rustfsadmin`).

## How it works

```mermaid
flowchart LR
  B[Browser<br>Next.js] -->|JWT + file parts| A[Express API]
  A -->|accounts| M[(MongoDB)]
  A -->|objects + thumbnails| S[(S3-compatible store)]
```

- **Storage is the source of truth.** Folders are key prefixes, so a file is
  `users/<id>/documents/plan.txt`. MongoDB holds accounts only, never file records, so the
  two cannot disagree.
- **Ownership is checked on every key.** The API takes object keys from the browser, so it
  refuses any key outside `users/<your id>/` before touching storage.
- **Thumbnails mirror the file's key** under `thumbnails/`, and move or go away with it.
- **S3 has no rename.** Renaming copies and then deletes. Renaming a big folder is slow, and
  if it is interrupted it can leave files in both places.

## API

Every `/api/files` route needs `Authorization: Bearer <token>`.

| Route | Purpose |
| --- | --- |
| `POST /api/auth/signup` | create an account |
| `POST /api/auth/login` | get a token, valid for 7 days |
| `GET /api/auth/me` | the signed-in account |
| `GET /api/files/list?prefix=` | folders and files at a path |
| `POST /api/files/folder` | create a folder |
| `POST /api/files/rename` | rename a file or folder |
| `POST /api/files/delete` | delete a file or folder |
| `POST /api/files/upload/initiate`, `/chunk`, `/complete` | upload in parts |
| `POST /api/files/upload` | upload in one request (the web app does not use this) |
| `GET /api/files/download-file?key=` | download a file |
| `GET /api/files/download/<folder>` | download a folder as a ZIP |
| `GET /api/files/signed-url?key=` | a direct link that works for 5 minutes |

## Tests

With Docker and the API running:

```bash
cd server && pnpm test
```

They sign up two accounts and call the real API, storage and database. They cover one
account trying to read, rename, overwrite and delete another's files, along with renames,
ZIPs and awkward names. They leave their test accounts behind, so don't point them at a
server you care about.

## Deploying

`pnpm build && pnpm start` in each folder. Set everything in `server/.env.example` on the
API's host, put the web app's address in `CORS_ORIGINS`, and set `NEXT_PUBLIC_API_BASE_URL`
when building the web app. For AWS S3, leave `S3_ENDPOINT` empty; for other providers, use
theirs. Replace the storage passwords in `docker-compose.yml` if you use it beyond your own
machine.

## What it doesn't do

- Share files between accounts or by public link.
- Search, move files between folders, or keep old versions.
- Limit storage per account, or rate-limit sign-in attempts.
- Reset a forgotten password or verify an email address.

## License

ISC. See [LICENSE](LICENSE).

Made by [Vikas Pritam (coldpacket)](https://www.vikaspritam.dev).
