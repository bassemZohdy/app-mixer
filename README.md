# App Mixer

**App Mixer** is an early-stage open-source, API-first, greenfield framework for agent-native applications. It combines conventional pages with a conversational interface. **Status: foundation prototype; not production ready.**

Base: main

## Getting started

Requires Node.js 22.22.2+ and npm. The SQLite repository uses the experimental built-in `node:sqlite` API.

```bash
npm install
npm test
npm run build
node packages/cli/dist/index.js create demo-app
cd demo-app
npm run dev
```

The test runner runs eight test files at once, on Windows no more than the machine has processors. Set `APP_MIXER_TEST_CONCURRENCY` to an integer from 1 to 32 to change that. A test file that is still running after 15 minutes is stopped, named and reported as failed; set `APP_MIXER_TEST_FILE_LIMIT_SECONDS` to change that, for example to debug a test with breakpoints.


Visit http://localhost:3000. The generated app has a workspace and chat placeholder. The workspace uses an initial A2UI renderer subset. Chat can connect to the local AG-UI agent; see the agent guide for configuration.

## Specifications and tracking

Every guide, specification and decision record is listed in the [documentation index](docs/README.md).

- [Requirements](docs/specs/requirements.md)
- [Architecture](docs/specs/architecture.md)
- [Application definition model](docs/specs/application-model.md)
- [Architecture decisions](docs/specs/decisions.md)
- [Initial implementation plan](docs/specs/implementation-plan.md)
- [Local plane APIs](docs/plane-apis.md)
- [A2UI renderer subset](docs/a2ui-renderer.md)
- [React host bridge prototype](docs/react-adapter.md)
- [Angular host bridge prototype](docs/angular-adapter.md)
- [React Native renderer prototype](docs/react-native-adapter.md)
- [Flutter renderer prototype](docs/flutter-adapter.md)
- [Agent adapter](docs/agent-adapter.md)
- [Development proposals](docs/development-proposals.md)
- [Capability registry](docs/capability-registry.md)
- [Published-definition cache](docs/published-cache.md)
- [Local Docker Compose](docs/local-compose.md)
- [TODO](TODO.md)
- [Handoff: what waits on the owner](HANDOFF.md)
- [CHANGELOG](CHANGELOG.md)

## Repository

`packages/core` provides in-memory and SQLite-backed versioned application definition stores. The SQLite store persists drafts and immutable published versions; it is a local prototype, not a production security boundary. `packages/cli` scaffolds a minimal standalone HTTP application. Local development Control Plane and Data Plane HTTP server factories are available in core; see the API guide for security limits. The CLI is for developer tooling only. The future Control Plane is optional; the Data Plane must execute published apps independently.

This project is independent of Super App Agent, open-workflow-agent and open-workflow-agentic. Initial Angular and React DOM bridges, React Native and Flutter renderer subsets, restricted OpenAPI GET integration, and local publication caches are available. Durable agent runs, memory, approvals, schedules, an offline queue, JWT capability authorization, a Kubernetes Data Plane package and observability are implemented as reference foundations (see the [documentation index](docs/README.md) and the acceptance checklists); full renderer parity, general OpenAPI support and a production-ready authorization and deployment story remain open work tracked in [TODO](TODO.md).

Licensed under [Apache-2.0](LICENSE). See the [foundation review](docs/foundation-review.md) for dependency licenses and prototype limitations.
