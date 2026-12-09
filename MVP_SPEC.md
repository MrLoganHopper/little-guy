# Scrappy MVP: Agent Task Compiler

## Goal

Prove one thing in about an hour of build time: an AI agent that solves a task once can have that task compiled into a plain Python script, and later requests for the same task run the script instead of the agent, with the same correct answer at a fraction of the cost and time.

Keep it scrappy. One Python file (plus a generated SQLite database), minimal dependencies, no web UI, no tests beyond the built-in benchmark. Favor working code over clean architecture.

## Stack

- Python 3.11+
- `anthropic` SDK (only external dependency)
- `sqlite3`, `subprocess`, `json`, `random`, `time` from the standard library
- Models set by environment variables:
  - `BIG_MODEL` (agent + compiler), default `claude-sonnet-5-5`
  - `SMALL_MODEL` (matcher), default `claude-haiku-5-5`
- `PRICES` dict at the top of the file: input and output price per million tokens for each model. Leave placeholder values with a comment telling the user to fill them in from the pricing page.

## Files

```
mvp.py          # everything
sales.db        # generated on first run
mvp_state.db    # traces + skills (SQLite), created on first run
```

## 1. Sample database (`make_db()`)

Generate `sales.db` with a fixed random seed (no Faker needed, use `random`):

- `customers(id, name, region, signup_date)`: 1,000 rows, region in {North, South, East, West, Central}, signup dates across 2025 and 2026
- `products(id, name, product_line)`: 50 rows, 5 product lines
- `orders(id, customer_id, product_id, order_date, amount, net_amount, channel)`: 20,000 rows across 2025 and 2026, channel in {web, retail, partner}, `amount` = `net_amount` * 1.08 (tax included)

Deliberate trap for the agent to discover: `region` lives on `customers`, not `orders`, and revenue must use `net_amount`, not `amount`.

## 2. Task generator (`make_requests()`)

Three task types, each with 3 phrasings, random parameters, and a gold SQL query that produces the correct answer:

1. **Revenue by dimension for a quarter.** Params: `quarter` (e.g. 2026-Q2), `group_by` in {region, channel}. Phrasings like "What was revenue by region in 2026 Q2?", "Break down Q2 2026 sales by channel", "Show me net revenue per region for the second quarter of 2026".
2. **Top N products by revenue in a month.** Params: `n` in {3, 5, 10}, `month` (e.g. 2025-11).
3. **New customers per region in a year.** Params: `year` in {2025, 2026}.

Generate 30 requests (10 per type), shuffled with a fixed seed. Store each with its gold answer (rows from the gold SQL).

## 3. Agent (`run_agent(request)`)

A plain tool-use loop on `BIG_MODEL`:

- Tools: `get_schema()` (returns all table schemas) and `run_sql(sql)` (read-only connection, returns up to 50 rows as JSON)
- System prompt: "You are a data analyst. Answer using SQL. When done, call `final_answer(sql)` with the single SQL query whose result answers the question."
- Third tool `final_answer(sql)`: ends the loop. The answer = the rows that SQL returns.
- Max 15 steps.
- Record every step (tool, arguments, short result), total input and output tokens, latency, and the final SQL.

## 4. Matcher (`match(request, skills)`)

One call to `SMALL_MODEL` with the request and the list of known skills (name, description, params JSON schema). It must return JSON only:

```json
{"skill": "<name or null>", "params": {...}, "confidence": 0.0}
```

Treat `skill` as null if confidence < 0.8 or the params fail basic validation against the schema (required keys present, enum values allowed).

## 5. Compiler (`compile_skill(traces)`)

Triggered when a task type has 2 successful agent runs (answer matched gold) and no compiled skill yet.

How runs get grouped into a task type: after every successful agent run that did not match an existing skill, call `BIG_MODEL` once to produce a **task signature** for it: `{name, description, params_schema, params}` (the params for this specific request). If the name matches an existing signature (exact or obviously the same), group the run there; otherwise create a new one. Keep this simple.

Compilation: one call to `BIG_MODEL` with the signature and the successful runs' final SQL and params. It returns a Python function:

```python
def run(params, conn):
    # returns list of rows
```

Rules in the compiler prompt:
- Value params (dates, numbers) must be bound with `?` placeholders, never formatted into the SQL string.
- Params that choose a column (like `group_by`) must go through an explicit allow-list dict mapping allowed values to column expressions.
- No imports other than `datetime`.
- Return rows as a list of lists.

## 6. Verifier (`verify(skill)`)

Run the compiled function on the params of every past successful run in that group, in a subprocess with a 10-second timeout and a read-only SQLite connection (`file:sales.db?mode=ro`, `uri=True`). Compare results to each run's gold answer (order-insensitive, numbers rounded to 2 decimals). If all pass, mark the skill `live`. If any fail, keep it `candidate` and print why.

Reject any script containing `import os`, `subprocess`, `open(`, `eval(`, `exec(`, `__import__` before running it.

## 7. Router (`handle(request)`)

```python
skill_match = match(request, live_skills)
if skill_match:
    rows = run_script_in_sandbox(skill, params)
    if ok: log(path="script"); return rows
log_and_fall_back()
rows = run_agent(request); log(path="agent")
then: signature + grouping, maybe compile + verify
```

Every request gets a log row: request, path (agent | script | fallback), tokens in and out per model, cost, latency, correct (vs gold).

## 8. Benchmark (`main()`)

1. Build the database and requests if missing.
2. Run all 30 requests in order through `handle()`.
3. Print:
   - A per-request line: `#  type  path  correct  cost  latency`
   - A summary table by path: count, accuracy, average cost, average latency
   - Total cost of compiling (signature + compiler calls) shown separately
   - Skills compiled and their status
4. Save all logs to `results.csv`.

## Acceptance criteria

- `python mvp.py` runs end to end with only `ANTHROPIC_API_KEY` set.
- All 3 task types end up with a `live` compiled skill.
- Requests served by `script` are correct at least 90% of the time.
- The summary shows script-path average cost and latency far below agent-path averages (expect script cost = matcher call only, and latency under 2 seconds).
- Total spend for one full run stays small; print the running total after each request and stop if it passes a `MAX_SPEND_USD` constant (default 5).

## Non-goals

No embeddings, no clustering library, no web UI, no MCP server, no browser automation, no multi-user support. Those come after this proves out.
