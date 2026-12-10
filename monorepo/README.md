# CuraSync

Healthcare platform with independently deployed web, mobile, and AI applications.

| Directory | Application | Stack |
| --- | --- | --- |
| apps/web | Website, patient/staff/caregiver portals, shared backend API | Next.js, React, Clerk, Supabase |
| apps/mobile | Patient mobile application | Expo, React Native, Clerk |
| apps/ai | Chat and symptom-analysis service | FastAPI, JamAI |

## Local development

Open this directory as the project root. Use Node.js 22.18 or later, pnpm 11, and Python 3.11. The root package provides commands, while web and mobile each keep their own lockfile and React version.

From the repository root:

```text
pnpm setup:js
pnpm dev:web
pnpm dev:mobile
```

Run the two dev commands in separate terminals. Copy each application's `.env.example` to a local file before starting it. Use `apps/web/.env.local`, `apps/mobile/.env` and `apps/ai/.env`. Fill in development values locally. Use a development database and Clerk instance.

The mobile app sends requests to the web API. The sample mobile URL works on the Android emulator. For iOS Simulator or a browser, use the local web address. For a physical device, use your computer's reachable LAN address. The mobile app defaults to the production API when `EXPO_PUBLIC_API_BASE_URL` is blank. See [mobile setup](apps/mobile/README.md).

The web API sends AI requests to `CURA_SYNC_AI_URL`. Set up the local FastAPI service from [the AI README](apps/ai/README.md). For the web database, read the [security rollout notes](apps/web/docs/security-ui-rollout.md) before applying either of the two new migrations.

## Local checks

```text
pnpm typecheck
pnpm lint:web
pnpm lint:mobile
pnpm test:web
```

Run the AI checks from `apps/ai`. Keep credentials in local environment files and use dummy data for integration checks.

On Windows, `py -3.11 scripts/verify-migration.py` checks the tracked repository layout and credential filenames in Git history. On macOS or Linux, use `python3.11` in place of `py -3.11`.

## Publishing

This is the combined repository. The three original directories are separate local backups. When you are ready to publish and deploy, follow the [GitHub and hosting migration guide](docs/MIGRATION.md).
