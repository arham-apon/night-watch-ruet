# Night Watch: Byte City Bank's real-time fraud rule engine

**BYTE CITY AI Hackathon, RUET CSE Fest 2K27.**

Night Watch reads the bank's fraud rules in plain English and decides on each payment as it happens. It is a single HTTP service. It receives one night of bank events, puts them back in order, and compiles the bank's rules from plain English. It then answers every payment with a decision (`APPROVE`, `HOLD` or `DECLINE`), keeps the ledger, and explains why.

| | |
|---|---|
| **Live service** | **https://fest.eniamza.com** (`GET /health` → `{"status":"ok"}`) |
| **Stack** | TypeScript · Node.js 20+ · Hono · SQLite (better-sqlite3, WAL) · Zod · Vitest |
| **Endpoints** | `GET /health`, `POST /decide` |
| **Rule compiler** | Deterministic English parser; an optional LLM fallback (any OpenAI-compatible endpoint, DeepSeek by default) handles wordings it cannot read |
| **Tests** | 123 unit tests, a byte-for-byte Night 0 replay, and an external black-box tester (41,677 checks) |

---

## Contents

1. [What the service does](#1-what-the-service-does)
2. [Quick start](#2-quick-start)
3. [Configuration](#3-configuration)
4. [API contract](#4-api-contract)
5. [How a request is processed](#5-how-a-request-is-processed)
6. [Ordering, duplicates, concurrency and isolation](#6-ordering-duplicates-concurrency-and-isolation)
7. [Money pipeline and bank mechanics](#7-money-pipeline-and-bank-mechanics)
8. [The rule compiler](#8-the-rule-compiler)
9. [Rule evaluation](#9-rule-evaluation)
10. [Facts and features](#10-facts-and-features)
11. [Decision registry (how ambiguities were resolved)](#11-decision-registry-how-ambiguities-were-resolved)
12. [Persistence](#12-persistence)
13. [Testing](#13-testing)
14. [Deployment and operations](#14-deployment-and-operations)
15. [Where each scoring dimension is handled](#15-where-each-scoring-dimension-is-handled)
16. [Project layout](#16-project-layout)
17. [Known limitations](#17-known-limitations)

---

## 1. What the service does

Each **night** is one session of events from the bank: logins, SIM swaps, device changes, payments, credits, analyst verdicts and rule changes. For each night the service:

1. **Opens the session** from `SESSION_START`. That event carries the night's window, its accounts and their opening balances, the analysts' hold capacity per hour, the gap timeout, and the first ruleset.
2. **Compiles the rules.** Each rule arrives as English text (for example *"If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before … decline it as an account takeover, freeze the account, and don't check any further rules."*). The compiler turns it into a condition tree over named facts.
3. **Restores the order of events.** Events can arrive out of order, more than once, or never. The service processes them strictly in `seq` order and waits a bounded time for missing ones.
4. **Decides on every payment.** Each money-out event goes through funds, freeze, rules, analyst capacity and the money effect, in that order. The answer carries the decision, reason codes, matched rules, actions, the balance after, the facts the rules read, and a readable explanation.
5. **Remembers everything.** Balances, holds, frozen accounts, confirmed fraud payees and every stored response are kept in SQLite. A duplicate is answered with exactly the first response.

**Event types handled:**

| Kind | Types | Answer |
|---|---|---|
| Session control | `SESSION_START`, `SESSION_END` | `ACK` (`SESSION_START` may answer `422 COMPILATION_FAILED` in strict mode) |
| Rules | `RULES_UPDATE` | `ACK`, or `422 COMPILATION_FAILED` in strict mode |
| Signals (no money) | `LOGIN`, `SIM_SWAP`, `DEVICE_CHANGE`, `PASSWORD_RESET`, `BENEFICIARY_ADD` | `ACK`. Recorded, because features count them |
| Analyst | `ANALYST_VERDICT` | `ACK`. Releases or captures a hold and marks fraud payees |
| Money out | `TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY` | `APPROVE` / `HOLD` / `DECLINE` with full body |
| Money in | `SALARY_CREDIT`, `REMITTANCE_IN` | `APPROVE`, credited (even into a frozen account) |

---

## 2. Quick start

### Requirements

- **Node.js 20 or newer.**
- A C/C++ toolchain, in case `better-sqlite3` has no prebuilt binary for your platform. Debian/Ubuntu needs `python3 make g++`. On Windows, the "Desktop development with C++" build tools.

### Run locally

```bash
git clone <this repository>
cd night-watch-ruet
npm ci                       # install exact dependency versions
cp .env.example .env         # then edit if needed (all values have defaults)
npm run build                # TypeScript → dist/
node --env-file=.env dist/index.js
# → listening on http://localhost:3000
```

During development, `npm run dev` runs `src/index.ts` with live reload (tsx watch).

Check it is up:

```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

### Run with Docker

```bash
docker build -t night-watch .
docker run -p 3000:3000 -v nw-data:/app/data --env-file .env night-watch
```

The image is a two-stage build. Stage 1 builds the native module and compiles TypeScript. Stage 2 is a slim runtime with `dist/` and production `node_modules` only. The database lives in the `/app/data` volume.

### npm scripts

| Script | What it does |
|---|---|
| `npm run build` | Compile `src/` to `dist/` (`tsc -p tsconfig.json`) |
| `npm start` | `node dist/index.js` (reads environment variables only; use `node --env-file=.env dist/index.js` to load `.env`) |
| `npm run dev` | Development server with reload (`tsx watch src/index.ts`) |
| `npm test` | All unit tests (`vitest run`) |
| `npm run typecheck` | Type-check without emitting |
| `npm run replay:night0 -- --base-url <url> [--fresh-session]` | Replay the official Night 0 against a running server and diff every status and body byte for byte |

---

## 3. Configuration

All settings are environment variables. `.env.example` lists them with their defaults. **Never commit `.env`**: it is git-ignored and docker-ignored because it can hold the LLM API key.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `./data/nightwatch.db` | SQLite file. `:memory:` is used by the tests. |
| `COMPILE_FAILURE_MODE` | `partial` | `partial`: a rule that cannot be compiled is dropped (logged as a warning) and the ruleset is accepted with the rest. `strict`: the whole ruleset is refused with `422 COMPILATION_FAILED`. `SESSION_START` then starts with an empty ruleset, and `RULES_UPDATE` keeps the previous one. |
| `DECISION_COMBINER` | `SEVERITY` | How several matched rules combine: `SEVERITY` (DECLINE > HOLD > APPROVE), `FIRST_MATCH` or `LAST_MATCH`. |
| `DEEPSEEK_API_KEY` | unset | Turns on the LLM fallback in the rule compiler. **When unset, the service makes no outbound network calls at all.** |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | Any OpenAI-compatible base URL (`/chat/completions` is appended). |
| `LLM_MODEL` | `deepseek-flash` | Model name sent to that endpoint. |
| `LLM_TIMEOUT_MS` | `5000` | Time budget per rule for the LLM call. |
| `WATCHDOG_MS` | `6500` | Hard cap on how long a request may stay parked waiting for earlier events. It keeps every answer under the grader's 8-second limit. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs are JSON lines on stdout. Memos and names are never logged. |

---

## 4. API contract

### `GET /health`

Returns `200 {"status":"ok"}`. It doesn't touch the database, so it answers even while nights are being processed.

### `POST /decide`

Takes one event as a JSON body (at most 1 MiB) and returns one JSON response. Every event type uses this route; its `type` field says which one it is. Field names follow the Night 0 file exactly: `session_id`, `seq`, `type`, `ts`, `received_at`, `config.accounts[]`, `config.rules`, `customer.*`, `counterparty.*`, `ref_seq`, `verdict`, and so on.

#### Example: a transfer (Night 0, seq 6)

Request:

```json
{
  "session_id": "S-014", "seq": 6, "type": "TRANSFER",
  "ts": "2026-12-10T23:20:00+06:00", "received_at": "2026-12-10T23:20:03+06:00",
  "customer": { "id": "C-113", "segment": "SALARIED", "age_band": "26-35", "avg_monthly_out": 30000,
                "home_geo": "Rajshahi", "account_age_days": 1460, "last_active_days": 1 },
  "account_id": "A-113", "rail": "NPSB", "device_id": "D-ff02", "geo": "Dhaka",
  "counterparty": { "account_id": "X-771", "bank": "Eastern Bank", "name": "Rakib Traders", "first_seen": null },
  "amount": 15000, "memo": "invest bonus"
}
```

Response (`200`):

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
}
```

#### Response shapes

| Event | Body |
|---|---|
| Non-money events | `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}` |
| Money events | `{decision, reason_codes, matched_rules, actions, balance_after, facts?, explanation}`, with keys always in this order |
| Errors | `{"error":"<CODE>"}` |

- `facts` is present only when the rule engine ran, so not on credits, frozen-account declines or insufficient-funds declines. It holds every built-in fact and `f.*` feature that an enabled rule reads, **including those whose value is `null`**. Internal `unknown:*` names are never shown.
- `actions` is `[]` or `[{"type":"FREEZE","account_id":"<id>"}]`.
- `balance_after` is the source account's balance after this event (a HOLD already reserves the amount).
- `explanation` is built only from the decision, reasons, rule ids and fact values. Free text from the event (memos, names) is never quoted in it.

#### Reason codes

| Code | Set by | Meaning |
|---|---|---|
| `ACCOUNT_TAKEOVER`, `MULE_ACTIVITY`, `SOCIAL_ENGINEERING_SCAM`, `CARD_TESTING`, `DORMANT_REACTIVATION` | Rules | Fraud families |
| `NONE` | Rules and default | Nothing to report |
| `ACCOUNT_FROZEN` | Pipeline step 2 | Source account is frozen |
| `INSUFFICIENT_FUNDS` | Pipeline step 3 | Balance lower than the amount |
| `HOLD_CAPACITY_EXCEEDED` | Pipeline step 5 | The rules said HOLD, but this Dhaka hour's analyst capacity is used up, so the payment is approved |

#### Errors and HTTP status

| Status | Code | When |
|---|---|---|
| `400` | `MALFORMED_JSON` | Body is not a JSON object |
| `400` | `MISSING_FIELD` | A required field is absent |
| `400` | `INVALID_FIELD` | Wrong type, bad timestamp format, bad enum, non-string `type`, `SESSION_START` with `seq ≠ 1` |
| `400` | `UNKNOWN_TYPE` | `type` is not one of the 15 event types |
| `400` | `UNKNOWN_SESSION` | No `SESSION_START` has been seen for this `session_id` |
| `400` | `UNKNOWN_ACCOUNT` | `account_id` (or an `INTERNAL` transfer's payee) is not an account of this night |
| `409` | `PAYLOAD_MISMATCH` | Same `session_id` + `seq` seen before with a different payload |
| `409` | `STALE_SEQ` | The `seq` was already given up as missing (the night has moved past it) |
| `422` | `COMPILATION_FAILED` | Strict mode only, on `SESSION_START` / `RULES_UPDATE` |

**A `400` or `409` never changes state.** Validation runs entirely before the event reaches the sequencer.

Timestamps (`ts`, `received_at`, `night_start`, `night_end`) must be in the form `YYYY-MM-DDTHH:MM:SS+06:00` (Dhaka time). `counterparty.first_seen` is a plain date, `YYYY-MM-DD`, or `null`. Request bodies over 1 MiB are refused as `MALFORMED_JSON`.

---

## 5. How a request is processed

```mermaid
flowchart TD
    A[POST /decide] --> B["A. Parse body<br/>MALFORMED_JSON"]
    B --> C["B. Envelope: session_id, seq, type, ts, received_at<br/>MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE"]
    C --> D["C. Session exists?<br/>UNKNOWN_SESSION"]
    D --> E["D. Type-specific fields + account membership<br/>INVALID_FIELD / UNKNOWN_ACCOUNT"]
    E --> F["E. Sequencer"]
    F -->|stored before, same payload| G[Replay stored response]
    F -->|stored before, different payload| H[409 PAYLOAD_MISMATCH]
    F -->|seq already given up| I[409 STALE_SEQ]
    F -->|new| J[Park in buffer until it is the next seq]
    J --> K["Process in one SQLite transaction:<br/>apply event, store event + response, advance next seq"]
    K --> L[Answer every waiter for this seq]
```

- **Steps A–D** live in `src/http/decide.ts` and `src/validation/`. They are pure checks and never write.
- **Step E** is in `src/engine/sequencer.ts`. Rule texts on `SESSION_START` / `RULES_UPDATE` start compiling **as soon as they arrive**, even while the event is still parked. Compilation (and any LLM call) therefore overlaps with waiting rather than adding to it.
- **Processing** (`src/engine/processor.ts`) runs inside a single `BEGIN IMMEDIATE` transaction. It applies the event's effect, records it in `events`, stores the exact response in `deliveries` and moves `next_expected_seq` forward. These either all happen or none do.

---

## 6. Ordering, duplicates, concurrency and isolation

### Out-of-order delivery and the gap timeout

Each night keeps the lowest `seq` it has not finished (`nextSeq`) and a buffer of events that arrived early.

- An event with `seq == nextSeq` is processed at once. After it, the buffer is drained while the next seq is present.
- An event that arrives early waits in the buffer. Its HTTP request stays open until its turn comes.
- When a higher seq is parked, every missing seq below it gets a **deadline of `gap_timeout_ms`** (from `SESSION_START`'s config; 1500 ms in Night 0), counted from the moment the gap was first seen. Gaps detected together expire together, so a run of missing events costs one timeout, not one per event.
- When a missing seq's deadline passes, it is **given up**: recorded in `skipped_seqs`, and the night moves on. If it arrives later, it gets `409 STALE_SEQ` and has no effect.
- A **watchdog** (`WATCHDOG_MS`, 6.5 s) checks every 500 ms and gives up any gap that is holding a request too long. No request can come near the 8-second limit, even when timers are delayed.

### Duplicates (idempotency)

- A duplicate of a **processed** event is matched by its canonical payload: sorted keys, with top-level `received_at` excluded, because redeliveries may carry a new arrival time. It is answered with the **stored status and body, byte for byte**, even if the rules have changed since.
- A duplicate of an event that is **still parked or in flight** joins the same pending request and gets the same answer when it completes.
- Same `seq` with a **different payload** gets `409 PAYLOAD_MISMATCH`.

### Concurrency

- Nights are independent. Each has its own buffer, timer and processing chain, so many nights run at once.
- Inside a night, processing is strictly one event at a time in `seq` order, through a promise chain.
- SQLite runs in WAL mode. Every event is one immediate transaction, so a burst of about 30 simultaneous requests cannot interleave half-applied state.

### Isolation

Every table is keyed by `session_id`. Balances, holds, capacity, frozen flags, confirmed fraud payees and feature history never leak between nights, even when two nights use the same account, card or device ids.

---

## 7. Money pipeline and bank mechanics

`src/engine/pipeline.ts`, `processMoney()`. The steps run in this exact order:

| Step | Rule |
|---|---|
| **1. Money in** | `SALARY_CREDIT` / `REMITTANCE_IN` are credited and `APPROVE`d with reason `NONE`, even into a frozen account. |
| **2. Frozen** | A money-out event from a frozen account is `DECLINE`d with `ACCOUNT_FROZEN`. |
| **3. Funds** | If `balance < amount`: `DECLINE` with `INSUFFICIENT_FUNDS`. A balance exactly equal to the amount passes. |
| **4. Rules** | The active ruleset is evaluated (sections [9](#9-rule-evaluation) and [10](#10-facts-and-features)). Facts are read against the balance **before** this payment. |
| **5. Hold capacity** | A final `HOLD` uses one slot in the Dhaka-clock hour in which the event happened. If that hour's `hold_capacity_per_hour` is used up, the result becomes `APPROVE` with `HOLD_CAPACITY_EXCEEDED`. Capacity never comes back within the hour, even when a hold is resolved. |
| **6. Freeze** | `FREEZE` happens only when the final decision is `DECLINE` **and** a matched DECLINE rule says to freeze. The account stays frozen for the rest of the night. |
| **7. Money effect** | `APPROVE`: debit. An `INTERNAL` transfer also credits the receiving account of this night. `HOLD`: debit now (reserved) and open a hold. `DECLINE`: no money moves. |

### Analyst verdicts (`ANALYST_VERDICT`)

`applyVerdict()` handles a verdict on the earlier event named by `ref_seq`:

- If that event was a `HOLD` and the hold is still **open**:
  - `FRAUD` **releases** it: the amount goes back to the sender.
  - `LEGIT` **captures** it: the debit becomes final, and an `INTERNAL` transfer now credits the receiver.
- In every other case there is no money effect: the event was not a hold, was already resolved, was never processed, was given up, is a future or its own seq, or is not a money event.
- A `FRAUD` verdict on a `TRANSFER` also marks that transfer's payee as a **confirmed fraudster**, whatever was decided about it. From then on `counterparty.confirmed_fraud` is `true` for every transfer to that payee. A repeated verdict changes nothing more.
- The verdict itself is always answered with a plain `ACK`.

---

## 8. The rule compiler

`src/engine/compiler/`. Each **enabled** rule's English `text` becomes `{ when: Condition, then: {decision, reason, freeze}, stop }`. Disabled rules are never compiled. The compiler is deterministic first; the LLM is only a fallback.

### Stage 1: normalize (`normalize.ts`)

- Unicode NFC, smart quotes straightened, lower-cased.
- **Masking first:** quoted literals become `«litN»` and parentheticals become `«parN»`. Bangla text, commas or "or" inside quotes or brackets can therefore never split a condition. String values keep their original case.
- **Phrases are fused into single tokens**, for example:

| Text | Token |
|---|---|
| `50000 Taka or more`, `at least 50000 Taka` | `«cmp:gte:50000:taka:»` |
| `60 minutes ago or less` | `«cmp:lte:60:minutes:ago»` |
| `more than`, `less than`, `no more than`, `exactly N` | `gt`, `lt`, `lte`, `eq` |
| `in the 10 minutes before this one`, `in the last 10 minutes` | `«win:10»` |
| `including this one` / `not counting this transfer` | `«inc»` / `«exc»` |
| `transfers, MFS cash-outs, card payments or bill payments` | `«out4»` (all four outgoing types) |
| `transfers or logins` / `transfers or MFS cash-outs` | `«tl»` / `«tm»` |
| `is missing or null` | `«ismissing»` |
| `is one of` / `is none of` / `is not equal to` | `«in»` / `«notin»` / `«neq»` |
| `contains any of these, ignoring case:` | `«contains»` |
| `is none of an empty list …` (with or without an explanatory `, which is …` tail) | `«notinempty»` (always true for a present value) |
| `aged 26 to 35`, `ages 26 to 35`, `60 or older` | the age-band enum `26-35`, `60+` |
| `city or district` | one noun, never an either/or |

### Stage 2: outcome (`outcome.ts`)

The decision, reason, freeze and stop/continue use fixed wording (Rule Language §1.7). They are cut out first, wherever they sit: before the condition ("Decline it as an account takeover … when …") or after it ("If …, then hold it …").

| Wording | Result |
|---|---|
| `decline` / `hold` / `approve` (and their other forms: declined, holding, …) | decision |
| `as an account takeover`, `as mule activity`, `as a social engineering scam`, `as card testing`, `as dormant reactivation` | reason |
| `with no fraud reason`, `with no reason` | reason `NONE` |
| `freeze the account` | `freeze: true` |
| `don't check any further rules` | `stop: true` |
| `keep checking the rest`, `after that, keep checking …` | `stop: false` |

Joining words left over ("then", "and", "for the analysts", "once that matches", "after that", …) are discarded. Any other text left after a sentence break is an error, so an unread clause never disappears silently.

### Stage 3: grammar (`grammar.ts`)

Recursive descent over the remaining tokens:

- `both A and B` → `all`. `either A or B` → `any`.
- `all of these: A, B and C` / `N things come together: …` → `all`. `any one of these: …` → `any`.
- `it's not the case that …` → `not`.
- Empty groups: "all of an empty list of conditions, which is always true" → `{all: []}`, and the `any` form → `{any: []}`.
- Plain `A and B or C` at one level is **refused** (`"and" and "or" mixed at one level`) rather than guessed.

### Stage 4: leaf (`leaf.ts`, `lexicon.ts`, `featureMatcher.ts`)

Each leaf becomes `{fact, op, value}`:

1. **Filters inside a count.** In "3 or more card payments **of 100 Taka or less**", the inner comparison becomes a feature filter (`small100`, `big10000`). This also applies when the outer test is not a number ("… is missing", "is not equal to").
2. **Operator and value.** These are `is missing`, list operators, `is not equal to`, numeric comparisons, or `is / equals / was VALUE` at the end of the leaf. Values are quoted strings, numbers, `true`/`false`/`null`, canonical enums, event-type names, and typed forms such as `the number 1` or `the string "X"`. Unquoted free text is never taken as a value.
3. **Yes/no facts.** Phrases such as "a payee they have never paid before", "made from the customer's usual city" and "the payee is confirmed as fraud" map to `counterparty.is_new`, `txn.geo_is_home` and `counterparty.confirmed_fraud`. This includes their negations and an explicit `whether … is false / is missing / is not equal to the number 1`. A bare profile field ("the customer's usual city is "Dhaka"") stays a profile field.
4. **Subject → fact**, tried in this order:
   - numeric built-ins (balance, hour, percent of monthly average, minutes since the payee was added, days since first paid);
   - exact event fields that look like features ("days since the account was opened", "last activity");
   - the **feature-signature matcher**, which reads **aggregation** (count, sum, max, distinct, minutes since, last value), **event kinds**, **filter**, **field**, **window**, **key** (account, customer, card, device, payee) and **inclusion of this event** from the wording, then picks the one of the 49 `f.*` keywords with exactly that signature;
   - the event-field lexicon (`event.amount`, `event.memo`, `event.customer.segment`, `event.counterparty.bank`, …);
   - otherwise `unknown:<words>`.

An `unknown:*` fact always evaluates as missing, so a leaf on it never fires, except under `is missing`. When the wording names a known feature family with a window that doesn't exist (for example a 90-minute version of a 60-minute feature), it becomes a deliberately missing `unknown:<family>_<N>m` rather than the nearest real window.

### LLM fallback (`llmFallback.ts`)

Used only when `DEEPSEEK_API_KEY` is set, and only for a rule the parser could not read or that needed a soft guess.

- **Request:** `POST {DEEPSEEK_BASE_URL}/chat/completions` with `model: LLM_MODEL`, `thinking: {"type":"disabled"}`, `response_format: {"type":"json_object"}`, `stream: false` and `max_tokens: 2048`. It uses plain `fetch` (no SDK), so provider-specific fields sit in the body.
- **Only the rule text is sent**, wrapped in `<rule_text>…</rule_text>`. Event data never leaves the process.
- **The answer is never trusted as is.** It is rebuilt from a flat node list and validated:
  - Zod schema, depth ≤ 5 and no cycles;
  - every fact is a known keyword or `unknown:*`;
  - every string value is a quoted literal from the text or a canonical enum;
  - every number appears in the text;
  - decision, reason, freeze and stop must equal what the deterministic outcome extractor found.
- HTTP errors, timeouts (`LLM_TIMEOUT_MS`), a `finish_reason` other than `stop`, or any validation failure → the rule counts as failed (see `COMPILE_FAILURE_MODE`). Successful answers are cached by `sha256(rule text)`.

### Compile failure modes

| Mode | `SESSION_START` | `RULES_UPDATE` |
|---|---|---|
| `partial` (default) | `ACK`; rules that failed are dropped and logged (`rule failed to compile`) | `ACK`; same |
| `strict` | `422 COMPILATION_FAILED`; the night starts with an empty ruleset (default outcome only) | `422 COMPILATION_FAILED`; the previous ruleset stays in force |

To see what a rule text compiles to, run `npx tsx tools/probe-compile.ts "<rule text>"`. With no arguments it prints every rule of Night 0.

---

## 9. Rule evaluation

`src/engine/evaluator.ts`

- **Order:** enabled rules by `priority` ascending, ties broken by `id` in code-point order.
- Each matched rule is recorded. A matched rule with `stop: true` ends evaluation (Rule Language §1.2).
- **Leaf semantics** (Rule Language §1.3–1.4). A leaf never throws and never returns a third value:
  - `is_missing` is true when the fact is absent or `null`. Any other operator on an absent or `null` fact is **false**.
  - `eq`, `neq`, `in` and `not_in` are **strictly typed**: `true` never equals `1`, and `"1"` never equals `1`.
  - `gt`, `gte`, `lt` and `lte` compare only number with number.
  - `contains_any` is a case-insensitive substring test after NFC normalisation, so it also works on Bangla.
  - `not_in []` is true for any present value. `in []` and `contains_any []` are always false.
- **Combining** (with the default `SEVERITY`): the final decision is the most severe among matched rules (DECLINE > HOLD > APPROVE). If nothing matched, the ruleset's `default` applies.
  - `reason_codes`: matched reasons in evaluation order, de-duplicated, with `NONE` dropped whenever another code exists.
  - `matched_rules`: every matched rule up to and including the first matched stop rule.

---

## 10. Facts and features

`src/engine/facts.ts` and `src/engine/features.ts`. A fact is computed only when a rule reads it, and at most once per event.

### Event paths

`event.<path>` reads any field of the event (`event.amount`, `event.memo`, `event.customer.home_geo`, `event.counterparty.first_seen`, …). An absent field or a `null` counts as missing.

### Built-in facts

| Fact | Value | Missing when |
|---|---|---|
| `account.balance` | Balance **before** this payment | Not a money-out event |
| `txn.hour` | Hour of `ts` on the Dhaka clock (0–23) | Not a money-out event |
| `txn.geo_is_home` | `event.geo == customer.home_geo` | Not a `TRANSFER`/`MFS_CASHOUT`, or either field absent |
| `txn.amount_pct_of_monthly_avg` | `floor(amount × 100 / max(1, avg_monthly_out))` | Not money-out, or no monthly average |
| `counterparty.is_new` | `counterparty.first_seen == null` | Not a `TRANSFER` |
| `counterparty.first_seen_days` | Days from `first_seen` to today (Dhaka dates) | Not a transfer, or `first_seen` null |
| `counterparty.confirmed_fraud` | Payee marked by a `FRAUD` verdict earlier tonight | Not a transfer |
| `counterparty.mins_since_beneficiary_add` | Minutes since this customer added this payee (`BENEFICIARY_ADD`) | Not a transfer, or never added |

### The 49 features (`f.*`)

Every feature is defined by an aggregation over the night's earlier events, matched on a **key** (the same account, customer, card, device or payee as this event), within a **window** of minutes before this event's `ts`. Six of them also count this event itself (`inc`). Counts and sums of nothing are `0`; max, minutes-since and last-value of nothing are missing.

| Family | Keywords |
|---|---|
| Outgoing payments (all four types), by account | `f.out_count_{10,15,20,25,30}m`, `f.out_cnt_60m`, `f.out_sum_{15,30,60,90}m`, `f.out_sum_30m_inc`, `f.mins_since_out` |
| New payees, by account | `f.out_new_sum_90m` (transfers whose `first_seen` is null) |
| Transfers | `f.tr_max_60m` (account), `f.cust_amt_60m` (customer, transfers + logins) |
| MFS cash-outs | `f.cashouts_10m`, `f.cash_max_45m` (account), `f.cash_count_60m` (customer), `f.agents_90m` (distinct agents, inc) |
| Cards, by card | `f.card_cnt_5m`, `f.card_count_10m`, `f.card_txn_15m`, `f.card_30m`, `f.small_card_10m` (≤ 100 Taka), `f.card_max_30m`, `f.card_max_120m` (inc) |
| Bills | `f.bills_20m` |
| Payee fan-in, by payee | `f.payers_60m`, `f.senders_15m` (inc), `f.senders_to_cp_60m` (inc), `f.cp_senders_30m` (inc) |
| Devices | `f.dev_big_60m` (transfers/cash-outs ≥ 10000), `f.dev_fail_30m`, `f.dev_people_60m` (distinct customers), `f.devices_60m` (distinct devices per customer) |
| Logins, by customer | `f.failed_logins_{20,30,45,60}m`, `f.failed_25m`, `f.mins_since_login`, `f.mins_since_fail` |
| Account changes, by customer | `f.mins_since_sim_swap`, `f.mins_since_device_change`, `f.mins_since_reset`, `f.new_device`, `f.last_reset_method` |
| Memos, by account | `f.last_memo` (transfers), `f.last_out_memo` (transfers + cash-outs) |

Only events that were actually processed count toward features. Given-up events and rejected (`400`/`409`) payloads never do.

---

## 11. Decision registry (how ambiguities were resolved)

Where the specification leaves a choice open, the choice is fixed and recorded in `src/config.ts` (`DECISIONS`):

| Id | Decision |
|---|---|
| D1 | Several matched rules combine by `DECISION_COMBINER` (default `SEVERITY`: DECLINE > HOLD > APPROVE). |
| D2 | `reason_codes`: matched reasons in evaluation order, de-duplicated, `NONE` dropped when another code exists. |
| D3 | `matched_rules`: every matched rule up to and including the first matched stop rule. |
| D4 | `unknown:*` facts are never shown in `facts`. |
| D5 | `FREEZE` only from a matched DECLINE rule with freeze, and only when the final decision is DECLINE. |
| D6 | Timestamps must be exactly `YYYY-MM-DDTHH:MM:SS+06:00`. |
| D7 | Gap timeout: each missing seq's deadline starts when a higher seq is first parked; gaps detected together expire together; the 6.5 s watchdog backs it up. |
| D8 | `COMPILE_FAILURE_MODE` (above). Disabled rules are never compiled. |
| D9 | A non-string `type` is `INVALID_FIELD` (not `UNKNOWN_TYPE`). |
| D10 | The canonical payload for duplicate detection excludes top-level `received_at`. |

---

## 12. Persistence

SQLite (`better-sqlite3`, WAL mode). The schema is created at boot and is idempotent (`src/db/schema.ts`). All queries are prepared statements (`src/db/repo.ts`).

| Table | Holds |
|---|---|
| `sessions` | Night config, `next_expected_seq`, active compiled ruleset, `ended` flag |
| `accounts` | Balance and frozen flag per account per night |
| `deliveries` | Canonical payload, status and exact response per `(session_id, seq)`, used to replay duplicates |
| `events` | Every processed event with indexed keys (account, customer, card, device, payee) and the time, used by features |
| `holds` | Open, released or captured holds |
| `hold_capacity_usage` | Holds used per Dhaka hour |
| `confirmed_fraud_payees` | Payees marked by `FRAUD` verdicts |
| `skipped_seqs` | Seqs given up after the gap timeout |

Everything that must survive a restart is in the database. The in-memory part is only the sequencing buffer: parked requests, gap timers and in-flight compilations.

---

## 13. Testing

### Unit and integration tests (`npm test`, 123 tests)

| File | Covers |
|---|---|
| `tests/m2.validation.test.ts` | `/health`; validation order: malformed JSON, then envelope (missing → invalid → unknown type), then unknown session → payload → unknown account; duplicate account ids |
| `tests/m3.sequencer.test.ts` | Out-of-order arrivals processed in seq order; duplicates replayed byte for byte, joined while in flight, mismatches rejected; gap timeout then `STALE_SEQ`; consecutive gaps share one deadline; sessions independent |
| `tests/m4.compiler.test.ts` | Golden compilations of the Night 0 rules (both wordings of R-ATO-02, R-ATO-03), a set of paraphrases with their decision, reason, freeze and stop, partial and strict modes, and accepting or rejecting an LLM answer |
| `tests/m4.paraphrases.test.ts` | 65 paraphrases mapped to features, built-ins and event paths, including every wording from the failure report |
| `tests/m4.llm.test.ts` | LLM fallback with a stubbed endpoint (no network): only the rule text is sent, in non-thinking JSON mode; a 503 or a truncated answer fails the rule |
| `tests/m6.pipeline.test.ts` | Money in (even when frozen), insufficient funds (equal balance passes), hold capacity per Dhaka hour, FRAUD/LEGIT verdicts, INTERNAL credits, strict and partial compile modes |
| `tests/m7.night0.test.ts` | The full official Night 0, every status and body byte for byte, then every delivery replayed again with identical bytes |
| `tests/m8.load.test.ts` | 600 shuffled concurrent events across 3 sessions all answered, with exact balances |

```bash
npm test
npm run typecheck
```

### Night 0 replay against a live server

```bash
npm run replay:night0 -- --base-url http://localhost:3000 --fresh-session
npm run replay:night0 -- --base-url https://fest.eniamza.com --fresh-session
```

`--fresh-session` adds a suffix to the session id, so the replay can be repeated against a server that has already seen it.

### External black-box tester

The service was also tested by a separate black-box tester that lives **outside this repository** and only talks HTTP. It generates random nights and ruleset wordings from a seed, computes the expected answers with its own reference implementation of the specification, and grades every field the way the scoring rules describe. Its suites cover Night 0, validation, rule engine, ledger, rule phrasing (compile), compound rules, all 49 features, out-of-order delivery, idempotency, concurrency, isolation, fuzzing and load.

Latest results:

| Target | Checks | Passed | Latency (p50 / p95 / max) |
|---|---:|---:|---|
| Local build, seed 2026 | 41,677 | **100 %** | 3 ms / 154 ms / 2.0 s |
| Local build, seed 90210, double scale | 81,646 | **100 %** | 2 ms / 279 ms / 2.0 s |
| **https://fest.eniamza.com**, seed 2026 | 41,677 | **100 %** | 56 ms / 888 ms / 1.7 s |

The bugs listed in the failure analysis from the earlier graded run have all been fixed, each with a regression test in `tests/m4.paraphrases.test.ts`:

- empty exclusion list with an explanatory tail;
- "ages 26 to 35";
- "last activity";
- home city read as a yes/no;
- yes/no facts under explicit operators;
- "never-before-paid payee";
- "different … values";
- amount filters inside a count under "is missing".

A comparison of the old and new compiler over 2,135 generated rule sentences showed no other change in output.

---

## 14. Deployment and operations

- **Live base URL:** `https://fest.eniamza.com`.
- **Run exactly one process per database file.** Sequencing state (parked requests, gap timers) lives in the process, so two processes on one database would each order events on their own.
- **Keep the database on a persistent volume** (`/app/data` in Docker). A restart then keeps balances, holds and stored responses, so duplicates after a restart are still answered exactly.
- **Health:** `GET /health` answers immediately with no database access, which suits platform health checks and the grader's 90-second readiness wait.
- **Timeouts:** every `/decide` answer is bounded by the gap timeout and the 6.5 s watchdog, below the grader's 8 s limit. With the LLM on, compilation runs while a rules event is parked. Each LLM call is capped at `LLM_TIMEOUT_MS`.
- **Logs:** JSON lines on stdout (`t`, `level`, `msg`, …). Warnings worth watching are `rule failed to compile`, `LLM fallback failed` and `gave up on missing seq`. Memos, names and other free text are never logged.
- **Secrets:** only `DEEPSEEK_API_KEY`, set as an environment variable on the host. It is never written to the database or the logs.
- **Resources:** a small free-tier instance is enough. SQLite with prepared statements and indexed feature lookups keeps answers in milliseconds.

---

## 15. Where each scoring dimension is handled

| Dimension (marks) | Main code |
|---|---|
| Facts & features (18) | `engine/facts.ts`, `engine/features.ts`, `compiler/featureMatcher.ts`, `compiler/lexicon.ts` |
| Rule engine (14) | `engine/compiler/*`, `engine/evaluator.ts` |
| Concurrency (12) | `engine/sequencer.ts` (one chain per night), immediate SQLite transactions |
| Out-of-order handling (12) | `engine/sequencer.ts` (buffer, shared gap deadlines, watchdog, `STALE_SEQ`) |
| Consequences in Taka (12) | Correct decisions overall; `engine/pipeline.ts` steps 4–7 |
| Ledger (10) | `engine/pipeline.ts` (debits, credits, holds, internal transfers), `applyVerdict()` |
| Idempotency (9) | `deliveries` table, `validation/canonical.ts`, waiter sharing in the sequencer |
| Validation (7) | `http/decide.ts`, `validation/schemas.ts`, `validation/validate.ts`, `validation/time.ts` |
| Isolation (6) | Every table keyed by `session_id`; one runtime per night |

---

## 16. Project layout

```
night-watch-ruet/
├── src/
│   ├── index.ts                 boot: config, database, sequencer, watchdog, HTTP server
│   ├── app.ts                   Hono app: GET /health, POST /decide
│   ├── config.ts                environment config and decision registry (D1–D10)
│   ├── log.ts                   JSON-lines logger
│   ├── http/decide.ts           validation steps A–D, then hand-off to the sequencer
│   ├── validation/
│   │   ├── schemas.ts           Zod schemas per event type
│   │   ├── validate.ts          parse, envelope, payload and account checks, error codes
│   │   ├── canonical.ts         canonical JSON for duplicate detection
│   │   └── time.ts              +06:00 timestamp parsing, Dhaka hour and date
│   ├── db/
│   │   ├── schema.ts            DDL (8 tables, feature indexes)
│   │   ├── client.ts            better-sqlite3 in WAL mode
│   │   └── repo.ts              prepared statements only
│   └── engine/
│       ├── sequencer.ts         ordering, gap timeout, duplicates, watchdog
│       ├── processor.ts         one event in one transaction
│       ├── pipeline.ts          money pipeline steps 1–7, analyst verdicts
│       ├── evaluator.ts         leaf semantics, rule order, decision combining
│       ├── facts.ts             built-in facts and event paths
│       ├── features.ts          the 49 feature definitions and their computation
│       ├── explanation.ts       readable explanations
│       ├── types.ts             shared types, reason codes, operators
│       └── compiler/
│           ├── index.ts         compile a ruleset; partial/strict; LLM hand-off
│           ├── normalize.ts     masking and phrase fusion
│           ├── outcome.ts       decision, reason, freeze, stop
│           ├── grammar.ts       both/either/all/any/not, empty groups
│           ├── leaf.ts          operator, value, subject → fact
│           ├── lexicon.ts       event fields, numeric built-ins, enums, event types
│           ├── featureMatcher.ts signature → f.* keyword
│           ├── llmFallback.ts   optional OpenAI-compatible fallback with validation
│           └── ast.ts           condition tree helpers
├── tests/                       Vitest suites (M2–M8) and the Night 0 fixture
├── tools/
│   ├── replay-night.ts          live byte-for-byte replay of a night fixture
│   └── probe-compile.ts         print what rule texts compile to
├── Dockerfile                   two-stage build, data volume at /app/data
├── .env.example                 every setting with its default
└── package.json
```

---

## 17. Known limitations

- **English coverage is broad but not unlimited.** A wording the parser has never seen, with the LLM fallback off or failing, is dropped in `partial` mode. A dropped HOLD/DECLINE rule then leaves the ruleset's default in force. The warning `rule failed to compile` in the logs names the rule.
- **The LLM fallback is not deterministic.** It is only used when the deterministic parser cannot read a rule, and its answers are strictly validated. Still, two runs could translate the same unusual sentence differently. Turning it off (leaving `DEEPSEEK_API_KEY` unset) makes the service fully deterministic.
- **Single process per database.** The service is not designed for horizontal scaling across processes sharing one SQLite file.
- **Decisions D1–D3** (combining several matched rules) follow the most likely reading of the specification. `DECISION_COMBINER` can switch the combining behaviour without a code change.
