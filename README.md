# MediaPilot Factory

MediaPilot Factory is a modular media-production development platform. It transforms a sourced story through an observable workflow into controlled media outputs.

This public development snapshot contains the application source, technical qualification fixtures and validation workflows. It contains no production configuration, operational records or private Git history. Published application data and operational mandates remain separate.

## Development

- Node.js 24.18.0
- pnpm 11.13.0
- Docker for disposable integration services

```bash
pnpm install --frozen-lockfile
pnpm verify
```

GitHub Actions runs on standard ubuntu-24.04 runners. The complete CI uses isolated PostgreSQL, Redis, MinIO and synthetic media fixtures. It has no deployment permissions or production credentials.

## Source and resources

The owner authorized publication of the project source. No additional software license is granted by this document. Dependencies retain their respective licenses. The public qualification media are generated from synthetic test inputs; third-party model weights are downloaded from their pinned upstream sources for internal qualification and are not distributed in this repository. Consult each upstream license before reusing those resources.
