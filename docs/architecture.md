# Architecture

## Decision

The backend starts as a TypeScript monorepo:

- `apps/api`: Fastify HTTP API.
- `packages/db`: Prisma schema, client, migrations, and seed data.
- PostgreSQL is the primary database.

This keeps the backend core explicit while leaving room for a later `apps/web` shadcn/ui frontend and a realtime collaboration service based on Yjs/WebSocket.

## Stage Coverage

The initial backend skeleton covers the first implementation slice from the roadmap:

- User, role, session, token, and audit entities.
- Space, folder, document, attachment, permission, activity log, archive/trash, user preference entities.
- Soft delete fields via `deleted_at`.
- Retention settings with a purge job.
- Auth endpoints for registration, login, refresh, logout-all, email verification, password reset, and TOTP setup/verification.

## Authorization Model

System roles:

- `superadmin`: platform control, archive visibility, global settings, role and policy management.
- `admin`: content and space administration within allowed scopes.
- `user`: ordinary workspace access through explicit or inherited permissions.

Object permissions can be attached to a space, folder, document, or attachment and grant actions such as view, create, edit, delete, publish, and manage access.
