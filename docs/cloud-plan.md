# Loam Cloud — plan

Status: **planned, not started** (written 2026-12-22, after v1.0.0).
Each phase still needs a go-ahead before work starts.

## Goal

One open-source codebase, two modes:

- **Local mode** (default, no config): today's Loam. Everything stays in the browser. This is what
  `loam-reader.vercel.app` keeps serving, and what anyone gets from `npm run dev`.
- **Cloud mode** (turned on by env vars): sign-in, and the library (books, audiobooks, notes,
  positions) lives in the cloud and follows you across devices. Jason's managed instance runs this.
  Anyone can self-host it with their own keys.

No fork. Both Vercel projects build from `master`.

## Decisions so far

- **Local-first.** IndexedDB stays the working copy in both modes (instant open, offline).
  Cloud mode adds a sync layer; the cloud is the source of truth across devices.
- **Open building blocks**, so self-hosting needs no closed service:
  - Database: **Postgres** (managed: Neon via Vercel Marketplace; self-host: any Postgres / Docker)
  - Files: **S3-compatible API** (managed: Cloudflare R2, 10 GB free and no download fees;
    self-host: MinIO, S3, Backblaze…)
  - Sign-in: **Better Auth** (open source, stores users in the same Postgres)
  - Clerk and Convex were considered and set aside: quicker, but closed services.
- **Mode switch by config.** Cloud mode only when all its env vars are set; otherwise no sign-in UI
  and the server routes are disabled (404).
- **Managed instance** = a second Vercel project (working name `loam-cloud`), private, sign-up
  restricted to an allowlist (just Jason). `loam-reader` stays local-only with no keys.
- **Books stay private**: private bucket, files only served to the signed-in owner, through
  short-lived signed URLs.

## Open questions (ask before starting)

1. **License**: MIT or AGPL-3.0? (Repo is public but has no LICENSE yet. AGPL if a paid managed
   service is ever likely.)
2. Name/URL of the managed instance (`loam-cloud`? custom domain?).
3. Sync audiobooks in phase 4, or keep audio per-device (cheaper; EPUBs + data only)?

## What gets synced (current storage, as of v1.0.0)

| Data | Where now | Sync? |
|---|---|---|
| Book record (title, author, cover, addedAt, openedAt, progress) | IndexedDB `books` | Yes |
| EPUB file | IndexedDB `files` key `<id>` | Yes (phase 4) |
| Audiobook file | IndexedDB `files` key `<id>:audio` | Phase 4, per question 3 |
| Audio chapter list (joined MP3s) | IndexedDB `files` key `<id>:audio-chapters` | Yes |
| Notes | IndexedDB `notes` | Yes |
| epub.js locations cache | IndexedDB `locations` | **No**, regenerated per device |
| Reader prefs | localStorage `loam:reader-prefs` | Yes (per user) |
| Audio position | localStorage `loam:audio-pos:<id>` | Yes |
| Playback rate | localStorage `loam:audio-rate` | Yes (per user) |
| Audio↔text sync links | localStorage `loam:sync:<id>` | Yes |
| Follow-audio toggle | localStorage `loam:follow-audio` | Yes (per user) |

Note: book ids are `crypto.randomUUID()`, so the same EPUB on two devices gets two ids. Cloud mode
should key books by **SHA-256 of the EPUB file** (or map local ids to cloud ids on first upload) so
an existing library merges instead of duplicating.

Callers of the storage modules (`@/lib/library`, `@/lib/audio`): shelf.tsx, contents-panel.tsx,
use-reader-keys.ts, mini-player.tsx, use-epub-reader.ts, use-audiobook.ts, settings-panel.tsx,
listen-panel.tsx. Plus direct localStorage use in use-sync.ts.

## Phases

### Phase 1 — License + one storage interface (no behaviour change)
- Add `LICENSE` (per question 1) and a License line in the README.
- Create `src/lib/store/` with a single typed interface covering everything in the table above
  (books, files, audio, notes, positions, prefs, sync links). Move the IndexedDB/localStorage code
  behind it unchanged (`local.ts`). Point all callers at the interface; move use-sync.ts's
  localStorage calls into it too.
- Every write goes through one place, which is where sync hooks in later. Add `updatedAt` to
  records that lack it (notes have it; books/progress/positions need it) with a DB version bump.
- Check: build passes, app behaves identically (shelf, reader, notes, audio, offline).

### Phase 2 — Cloud foundation (config, database, sign-in)
- `src/lib/config.ts`: `cloudEnabled` when DATABASE_URL, BETTER_AUTH_SECRET, S3_* are all set.
- Provision Neon through the Vercel Marketplace on the `loam-cloud` project (run the marketplace
  skill's discover/install flow; `vercel env pull`).
- Drizzle schema: users/sessions (Better Auth), books, notes, positions, prefs, sync_links, each
  with `user_id`, `updated_at`, `deleted_at` (tombstones).
- Better Auth: email + magic link or passkey; sign-up allowlist via env (`LOAM_ALLOWED_EMAILS`).
- Sign-in screen and account menu only render in cloud mode. Route handlers return 404 when off.
- Docker Compose (Postgres + MinIO) and `.env.example` for self-hosters and local dev.

### Phase 3 — Sync data (notes, progress, positions, prefs, shelf)
- Simple last-write-wins by `updated_at`, per record. Push queue in IndexedDB so offline edits
  sync later. Pull changes since the last sync cursor on open, on focus, and every ~minute while
  reading. Progress writes throttled (at most every few seconds; flush on leaving a book).
- First sign-in on a device with an existing local library: upload/merge it (dedupe by file hash).

### Phase 4 — Files (EPUBs, then audiobooks)
- Direct browser → R2 uploads with presigned URLs (Vercel functions cap request bodies at 4.5 MB;
  audiobooks are hundreds of MB). Multipart upload for large audio.
- Download on first open on a new device, cached in IndexedDB as now. Show progress.
- Shelf shows cloud books not yet downloaded (cover + title), downloaded on tap.

### Phase 5 — Managed instance
- Create Vercel project `loam-cloud` from the same repo, set env vars, R2 bucket (private),
  allowlist Jason's email. Check sign-in, upload, a second device, offline.
- README: "Self-host with cloud sync" section.

## Constraints to keep

- Lightweight: no new client dependencies in local mode; cloud code loaded only in cloud mode.
- Free tiers where possible (Neon free, R2 10 GB free, Better Auth free).
- Plan + go-ahead before each phase (user's global rule).
