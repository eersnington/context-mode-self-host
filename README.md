<h1 align="center">Context Mode Gateway, self-hosted</h1>

<p align="center">Run the Context Mode Gateway on one Linux machine, with OpenOrange and Rivet Engine instead of Cloudflare.</p>

![Clients send requests to HAProxy on port 8080. HAProxy sends them to OpenOrange node 1 or node 2, and only to nodes whose /cdn-cgi/orange/ready check answers 200. Each node runs orange serve with the gateway and connects through HAProxy on port 6420 to three Rivet Engines. The Engines keep their data in a versioned bucket in RustFS. The gateway's R2 buckets are also in RustFS. Outbound fetch from a node can go through your own HTTPS proxy.](stack/architecture.svg)

| Component | Version |
| --- | --- |
| OpenOrange | `open-orange@1.0.9-rc.2` |
| Rivet Engine | `rivetdev/engine:3.1.3-rc.1` |
| RivetKit | `3.1.3-rc.1`. The node image build fails on any other version. |
| RustFS | `1.0.7` |
| Node.js | 22 |

## Quickstart

Requires Docker with Compose v2.

```sh
echo "RIVET_ADMIN_TOKEN=$(openssl rand -hex 32)" > .env
docker compose up -d --build
curl -X POST localhost:8080/api/t/alice/settings -d '{"model":"haiku"}'    # {"model":"haiku"}
```

The first start takes about a minute: the Engines must be able to place the `default` pool before the nodes connect.

This starts `app/`, a small example Worker that uses the same Cloudflare features as the gateway: SQLite Durable Objects (one with FTS5, one with an alarm), KV, R2, a cron trigger, static assets, a Worker Loader, outbound fetch and a secret. Its routes are listed in `app/src/index.js`. Next, run the gateway.

> [!NOTE]
> The Worker Loader needs an x86-64 host. On arm64 (for example Docker on an Apple silicon Mac), its VM cannot start and the node exits.

Load tests and results: [bench/README.md](bench/README.md).

Deploying for production: [AGENTS.md](AGENTS.md).

## Run the gateway

Set these in `.env`, then run `docker compose up -d` again.

| Setting | Value |
| --- | --- |
| `APP_DIR` | Your gateway checkout. It needs `wrangler.json`, installed `node_modules`, and secrets in `.dev.vars`. |
| `R2_BUCKETS` | Your R2 `bucket_name` values, comma-separated. Also add `ORANGE_R2_<BUCKET>_S3_ENDPOINT: http://rustfs:9000` for each one under `x-node` in `compose.yaml`. |
| `HTTPS_PROXY` | Your proxy, if the nodes have no direct internet access. |

The gateway's `wrangler.json` needs the same settings as `app/wrangler.json`:

```json
"compatibility_date": "2025-09-02",
"compatibility_flags": ["nodejs_compat", "enable_request_signal", "enable_ctx_exports"]
```

`docker compose restart node-1` loads a changed build.

## Load balancer

Point your load balancer's health check at `GET /cdn-cgi/orange/ready`, not `/__version`. The route answers 503 as soon as a node gets SIGTERM, so the node leaves rotation before it stops:

```mermaid
sequenceDiagram
    participant LB as Load balancer
    participant N as Node
    N->>N: SIGTERM
    LB->>N: GET /cdn-cgi/orange/ready
    N-->>LB: 503, node leaves rotation
    N->>N: finish requests, move Durable Objects, exit within 55 s
    N->>N: restart
    LB->>N: GET /cdn-cgi/orange/ready
    N-->>LB: 200, node is back
```

`stack/haproxy.cfg` checks every second. It retries a request on the other node only when the connection failed before the request was sent, so a write never runs twice.

## Outbound traffic

Worker `fetch()` uses `HTTPS_PROXY` from OpenOrange 1.0.9-rc.1 on, so no patch is needed. `NO_PROXY` keeps traffic to the load balancer and RustFS direct.

## Failure tests

Run your load harness against `localhost:8080` during each test.

| Test | Command |
| --- | --- |
| kill -9 a node | `sudo kill -9 "$(docker inspect -f '{{.State.Pid}}' "$(docker compose ps -q node-1)")"` |
| Rolling restart | `docker compose restart node-1`, wait until it is ready, then the same for `node-2` |

The node restarts by itself after kill -9 (`restart: always`).

> [!NOTE]
> `docker compose kill` does not work for the kill -9 test. Docker does not restart a container that you killed with it.

To wait until a node is ready:

```sh
until docker compose exec -T node-1 node -e 'fetch("http://127.0.0.1:8080/cdn-cgi/orange/ready").then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))'; do sleep 1; done
```

## Stop

```sh
docker compose down      # keeps Engine logs and RustFS data
docker compose down -v   # deletes them
```
