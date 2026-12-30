# Coles CLI

An unofficial read-only CLI for searching Coles Australia products and comparing pack prices, unit prices, and offers. It uses [Omkar's Coles Scraper](https://github.com/omkarcloud/coles-scraper).

## Install and use

Requires Node.js 24 or newer. Install from npm once the package is published.

```sh
npm install -g coles-cli
coles --help
coles --version
```

You can connect in either of two ways.

- **Self-hosted, no account.** Follow the [Coles Scraper setup](https://github.com/omkarcloud/coles-scraper) to start its Python service locally. The CLI defaults to port 8000 on loopback. Set `COLES_LOCAL_PORT` if your service listens on another port. Coles can block requests from the machine running the scraper.
- **Hosted free tier.** Sign up for [Omkar Cloud](https://www.omkar.cloud/tools/coles-api/home) and set `OMKAR_API_KEY` to use its HTTPS endpoint. Omkar advertises 1,000 free calls per month without a credit card. Each CLI cache miss uses one API call. Keep the key in your environment.

```sh
coles search "rolled oats" --limit 8
coles search "rolled oats" --specials --page 2
coles details 8150288 --json
coles details 8150288 --offline --json
coles status --json
```

Each search fetches one relevance-ranked result page, starting at page 1. Omkar's documented page size is 48 and the CLI supports pages 1–104. `--specials` filters the fetched page before applying `--limit` (default 20). A page with no displayed specials can still have further pages. `pagination.total` and `hasMore` refer to the upstream query before local filtering.

Prices are in AUD for Omkar's default online context at Coles Burwood East, Victoria (store 584). They can differ from local or checkout prices. The CLI rejects a response priced in another context. Use the pack price and the comparable unit price separately from any conditional multibuy offer.

## JSON

Successful commands write one JSON object to stdout. Failures exit nonzero and write diagnostics to stderr, with no JSON stdout. Lookup failures have a stable code prefix, including `CACHE_MISS`, `COOLDOWN`, `RATE_LIMITED`, `BLOCKED`, `PRODUCT_NOT_FOUND`, `INVALID_RESPONSE`, and `AUTH_REQUIRED`.

Search and details share the following metadata.

| Field | Meaning |
| --- | --- |
| `source` | Provider, retailer and provider API version |
| `fetchedAt` | ISO 8601 UTC time at which the CLI received and validated the upstream result |
| `cache.status` | `miss` for a new fetch, `hit` for a fresh record, or `stale` for an expired offline record |
| `priceContext` | `{ "type": "default-online", "country": "AU", "currency": "AUD", "storeId": "584" }` |

Search adds `query`, `specialsOnly`, `pagination` (`page`, `pageSize`, `total`, `hasMore`, `fetchedCount`), and `products`. Details adds `recordType` (`details` or `search-summary`) and `product`.

Each product has a string `id` and `name`, plus nullable `brand`, `url`, `packSize`, `price`, `unitPrice`, `promotion`, `ingredients`, `allergens`, `nutrition`, and `upstreamUpdatedAt`. Money fields are numbers in AUD. A missing value is `null` and a reported zero remains `0`.

- `unitPrice` contains `amount`, `quantity`, `unit` (lowercase), and the original `text`. For example, $0.70 per 100 g is `{ "amount": 0.7, "quantity": 100, "unit": "g", "text": "$0.70/ 100g" }`.
- `promotion` contains `type`, `specialType`, `label`, `terms`, `wasPrice`, `savings`, and `multibuy`. `terms` preserves conditions such as “Pick any 2 for $6” and `multibuy` keeps the provider's structured offer when supplied.
- `nutrition` contains `servingSize`, `servingsPerPack`, `perServing`, `per100`, `per100Label`, and `dailyIntakeNote`. Nutrient rows contain `name`, `value`, and `dailyIntake`. `upstreamUpdatedAt` is a separate provider timestamp when supplied.

`status` reports the provider and price context, the cache directory, per-kind TTLs in milliseconds and record counts, and cooldown status for the configured local or hosted mode. It reads local state only.

## Cache and requests

The cache is under `%LOCALAPPDATA%\coles-cli` on Windows or `$XDG_CACHE_HOME/coles-cli` on other systems (default `~/.cache/coles-cli`). Override the root with `COLES_CACHE_DIR`. Entries are organized by schema version, provider, country, and price context. Search pages and their product summaries are fresh for five minutes. Full details are fresh for 30 minutes. To clear cached records, remove the directory shown by `coles status`.

Online requests use fresh cache records when available. Offline mode makes zero requests and prefers cached full details, including expired records. When only a search summary is available, offline details return it with `recordType: "search-summary"`. Search-page cache entries can be reused with a different limit or specials filter.

Each request has a two-minute timeout and a 4 MiB response limit. The CLI records a cooldown for HTTP 429 and for error responses that supply `Retry-After`. A missing or invalid rate-limit deadline defaults to one minute. Fresh cache reads and offline commands remain available during a cooldown.

## Develop and verify

Use the pinned Bun version from `package.json` to install dependencies.

```sh
bun ci
bun run check
npm test
npm run verify:pack
node dist/cli.js --help
```

CI runs the same checks on Windows and Linux. The fixture tests replace HTTP with deterministic responses. The pack check installs the resulting tarball in an isolated npm prefix and exercises the executable using Node alone.

With the self-hosted service running or the hosted free tier configured, run `npm run test:live` before the first release. It uses an empty temporary cache for one search and two independent product lookups.

## Release setup

1. Use the public [SNIKO/coles-cli](https://github.com/SNIKO/coles-cli) repository with `master` as the default branch, or update the repository URL in `package.json` and both default-branch references in the Changesets config and release workflow to match your destination.
2. In GitHub Actions settings, allow Actions to create pull requests. Require the `Test on ubuntu-latest` and `Test on windows-latest` checks. The release workflow explicitly dispatches CI on the Changesets branch when it updates the release PR.
3. Complete the live check and confirm the npm package ownership. If npm requires an initial manual publication before registering a trusted publisher, an authorized npm owner can run `npm pack`, verify that exact tarball with `npm run verify:pack -- ./coles-cli-0.1.0.tgz`, and publish it with `npm publish ./coles-cli-0.1.0.tgz --access public` from the initial release commit. For a manual bootstrap, also create a GitHub release with tag `v0.1.0` at that commit.
4. In npm's [Trusted Publishing settings](https://docs.npmjs.com/trusted-publishers/), register GitHub owner `SNIKO`, repository `coles-cli`, and workflow filename `release.yml`, with permission to publish. Set the GitHub repository variable `NPM_RELEASE_ENABLED` to `true` when ready to publish. Routine publishes use GitHub OIDC with npm's automatic provenance for public repositories and packages.

Add a Changeset with `bun run changeset` for user-facing changes. Once the Changeset reaches the default branch, the release workflow creates or updates the version PR. Merging that PR runs both CI jobs, installs the packed tarball for verification, publishes that exact artifact if its version is new, and creates a matching `v<VERSION>` Git tag and GitHub release. An already published version is skipped.
