# MediaPilot Factory public development guide

This public repository is a sanitized development snapshot. The private operational repository is authoritative for deployed business data and confidential operating procedures.

## Architecture

- Core API owns business transitions; PostgreSQL is the source of truth.
- Scheduler handles asynchronous jobs; Redis transports work.
- Domain, application, contracts, infrastructure packages and adapters have inward dependencies.
- Keep migrations immutable; preserve workspace isolation, idempotency, auditability and stable error codes.

## Validation

Use Node.js 24.18.0 and pnpm 11.13.0. Run `pnpm install --frozen-lockfile`, `pnpm verify` and the GitHub CI workflow. Integration validation uses disposable services and synthetic inputs. All changes must pass CI Gate and Confidentiality Gate.

The repository does not deploy applications. Use no production access, credentials, personal information, internal records or private configuration in code, fixtures, logs or pull requests. The public development repository is independent of the private operational archive. Do not mix projects.
