# Balancia documentation

Balancia is a free, open-source shared expense tracker that can be used at
[balancia.app](https://balancia.app) or self-hosted with Docker Compose. This
index routes customers, instance operators and contributors to the shortest
useful guide.

## Choosing Balancia

| Guide                                             | Best for                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [Frequently asked questions](faq.md)              | Short, direct answers about cost, privacy, accounts, currencies, migration and limitations |
| [Balancia vs Splitwise](compare-splitwise.md)     | Deciding between a self-hosted open-source tool and a managed service                      |
| [Balancia vs tricount](compare-tricount.md)       | Comparing data control and complete exports with native apps and offline entry             |
| [Implementation status](implementation-status.md) | What is complete, what is limited and what comes next                                      |

## Running Balancia

| Guide                                       | Best for                                                              |
| ------------------------------------------- | --------------------------------------------------------------------- |
| [Self-hosting](self-hosting.md)             | First install, HTTPS, reverse proxies, upgrades and production checks |
| [Environment reference](environment.md)     | Every configuration variable and its default                          |
| [Backup and restore](backup-and-restore.md) | Protecting and recovering secrets, PostgreSQL data and receipts       |
| [Cloud backup](cloud-backup.md)             | Encrypted backups of a group owner's groups to their own cloud        |
| [Docker Hub image](docker-hub.md)           | Tags, architectures and running the published image directly          |
| [Splitwise migration](data-migration.md)    | Importing a CSV export or JSON backup safely                          |
| [Notifications](notifications.md)           | In-app notifications, Web Push and delivery behavior                  |
| [Email](emails.md)                          | Verification, password recovery, what waits for you, and previews     |
| [Running a demo](demo.md)                   | A public try-before-you-sign-up instance that stores nothing          |

## Understanding and trusting Balancia

| Guide                                             | Best for                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Security policy and model](../SECURITY.md)       | Authentication, guest access, authorization, uploads and reporting a vulnerability |
| [Financial correctness](financial-correctness.md) | Exact amounts, rounding, currencies, conversions and balance invariants            |
| [Telemetry](telemetry.md)                         | What can be measured, what is never collected and how opt-in works                 |
| [Dependency licensing](licensing.md)              | AGPL obligations and the production dependency policy                              |
| [Receipt scanning](receipt-scanning.md)           | Local OCR, model files, parsing and privacy                                        |
| [Automatic categorization](categorization.md)     | Local rules, confidence and learned overrides                                      |
| [Offline expense entry](offline.md)               | Recording with no network, the send queue and writing an expense exactly once      |
| [Comments](comments.md)                           | Talking about an expense: who reads, who is told, and what leaves them out         |
| [Live groups](live-updates.md)                    | Offering what others changed, showing what they are writing, and who may hear it   |
| [Settling up](settling-up.md)                     | Payment codes and links, which schemes are supported, and why the rest are not     |
| [Appearance](appearance.md)                       | Theme, surfaces, contrast and the accent, and why the money colours never move     |
| [Being found](seo.md)                             | The public pages, their addresses per language, and what crawlers are told         |
| [Measuring acquisition](analytics.md)             | The one number, the funnel behind it, and what is set up to read them              |

## Developing Balancia

| Guide                                    | Best for                                                    |
| ---------------------------------------- | ----------------------------------------------------------- |
| [Development](development.md)            | Local setup, tests, project structure and stack notes       |
| [Architecture](architecture.md)          | Boundaries, data flow and design decisions                  |
| [Shortcuts and automation](shortcuts.md) | Wiring a phone, a crontab or a tablet to your own instance  |
| [The mobile API](mobile-api.md)          | The JSON routes, API keys and what a key may reach          |
| [AI assistants](ai-agents.md)            | Connecting Claude, ChatGPT or an editor, and what it may do |
| [Translations](translations.md)          | Helping translate, adding a language, and the two Weblates  |
| [Contributing](../CONTRIBUTING.md)       | Proposing, implementing and verifying a change              |
| [Code of conduct](../CODE_OF_CONDUCT.md) | Community expectations                                      |
| [Support](../SUPPORT.md)                 | Where questions, bugs, ideas and security reports belong    |

## Three useful starting points

- **I want to try it:** open [balancia.app](https://balancia.app).
- **I want to own the deployment:** follow the
  [Docker quick start](self-hosting.md#quick-start).
- **I want to work on the code:** follow [development.md](development.md), then
  read [CONTRIBUTING.md](../CONTRIBUTING.md).
