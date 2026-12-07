# Results

OpenOrange 1.0.9-rc.2 and Rivet Engine 3.1.3-rc.1 against the numbers in [Self-hosting Durable Objects](https://contextmode.ai/blog/four-ways-to-self-host-durable-objects) for OpenOrange 1.0.8. Same 5 tests, same parameters.

| | OpenOrange 1.0.8 (the post) | OpenOrange 1.0.9-rc.2 |
| --- | --- | --- |
| Rivet Engine | 3.1.2 | **3.1.3-rc.1** |
| Machine | 8 vCPU Intel Xeon, 15.6 GiB, Debian 13, shared host | 8 vCPU Intel Xeon 6973P-C (newer), 15 GiB, Debian 13, Azure VM, nothing else running |
| App | the Context Mode Gateway | the example Worker in `app/` |

## At a glance

![Durable Object latency. Read p50: OpenOrange 1.0.8 36 ms, 1.0.9-rc.2 12.6 ms, 2.9 times faster. Read p99: 62.4 ms vs 33.1 ms, 1.9 times faster. Write p50: 128.3 ms vs 18.4 ms, 7.0 times faster. Write p99: 248 ms vs 41.2 ms, 6.0 times faster.](latency.svg)

![Throughput with 10 clients for 30 seconds: OpenOrange 1.0.8 462 requests per second, 1.0.9-rc.2 1,318, 2.9 times more. Both had 0 errors.](throughput.svg)

![Time to create fresh tenants with 16 clients. 200 tenants: OpenOrange 1.0.8 13.8 s, 1.0.9-rc.2 3.7 s. 400 tenants: 1.0.8 226 s with 383 of 400 created, 1.0.9-rc.2 9.2 s with all 400. 1,000 tenants: 1.0.8 392 s with 969 created, 1.0.9-rc.2 34.5 s with all 1,000.](scale.svg)

![Rolling restart under load. OpenOrange 1.0.8: 14.3% of requests failed, 40,494 of 283,726. OpenOrange 1.0.9-rc.2: 3 of 231,655 failed, 0.0013%, in the worse of 2 runs.](rolling.svg)

The post's load balancer checked `/__version`, which kept answering 200 while a node drained. 1.0.9 adds `/cdn-cgi/orange/ready`, which answers 503 from `SIGTERM`, so the node leaves rotation first.

| kill -9 a node during writes | OpenOrange 1.0.8 (the post) | OpenOrange 1.0.9-rc.2 |
| --- | --- | --- |
| Acknowledged writes lost | **0** of 267 | **0** of 1,441 |

> [!NOTE]
> Not like for like. The post ran the real gateway; 1.0.9-rc.2 ran the smaller example Worker in `app/` on a newer CPU. Run `bench/` against the gateway (`APP_DIR` in the root README) for a direct comparison.

## Run it

Start the stack (root README), then:

```sh
bench() { docker run --rm --network context-mode-self-host_default -v "$PWD/bench:/b:ro" node:22-bookworm-slim node --experimental-strip-types --no-warnings /b/index.ts "$@"; }

bench do_read 2000 20; bench do_write 2000 20               # latency, 2,000 requests over 50 tenants
bench mix 30 10                                             # throughput, 30 s, 10 clients
bench scale 200 16; bench scale 400 16; bench scale 1000 16 # fresh tenants
bench writer 60 8    # during this, kill -9 node-1 at 15 s (root README); reads back every acknowledged write
bench mix 200 10     # during this, restart node-1, wait for ready, then node-2
```

Each scenario prints one JSON line: count, errors, p50/p95/p99/max in ms, requests per second.

<details>
<summary>Full numbers</summary>

**Latency**, 2,000 requests over 50 tenants. Post: Table 7.

| Test | Clients | Source | p50 | p95 | p99 | rps | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| version | 10 | 1.0.8 (the post) | 3 | 7.6 | 13.6 | 2,636 | 0 |
| version | 10 | 1.0.9-rc.2 | 2.7 | 4.9 | 8.3 | 3,367 | 0 |
| DO read | 20 | 1.0.8 (the post) | 36 | 56.1 | 62.4 | 545 | 0 |
| DO read | 20 | 1.0.9-rc.2 | 12.6 | 24.6 | 33.1 | 1,462 | 0 |
| DO write | 20 | 1.0.8 (the post) | 128.3 | 204.3 | 248 | 151 | 0 |
| DO write | 20 | 1.0.9-rc.2 | 18.4 | 27.6 | 41.2 | 1,029 | 0 |

**Throughput**, 10 clients, 30 s. Post: Table 8.

| Source | Requests | rps | Errors | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1.0.8 (the post) | 13,845 | 462 | 0 | 16.1 | 52.6 | 74.7 | 282 |
| 1.0.9-rc.2 | 39,528 | 1,318 | 0 | 7.9 | 13.8 | 17.3 | 89.2 |

**Scale**, 16 clients. Each tenant writes 3 SQLite Durable Objects. Post: Table 9, run 2.

| Tenants | Source | Created | Seconds | p50 ms | p99 ms |
| --- | --- | --- | --- | --- | --- |
| 200 | 1.0.8 (the post) | 200 | 13.8 | | |
| 200 | 1.0.9-rc.2 | 200 | 3.7 | 291.6 | 398 |
| 400 | 1.0.8 (the post) | 383 | 226.3 | | |
| 400 | 1.0.9-rc.2 | 400 | 9.2 | 339.7 | 788.7 |
| 1,000 | 1.0.8 (the post) | 969 | 392.0 | | |
| 1,000 | 1.0.9-rc.2 | 1,000 | 34.5 | 396.7 | 3,675.9 |

**kill -9**, 8 clients, a fresh tenant per write for 60 s; node 1 gets `SIGKILL` at 15 s, then every acknowledged write is read back. Post: Table 10.

| Source | Attempted | Acknowledged | Acknowledged lost | Errors | p50 | p99 | max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1.0.8 (the post) | 337 | 267 | 0 | 70 | | | |
| 1.0.9-rc.2 | 1,449 | 1,441 | 0 | 8: `500` ×4, socket closed ×4 | 78.1 | 231.1 | 56,643 |

The 8 errors all came within 5 ms of the kill. One request waited 56.6 s for its Durable Object to move to the other node.

**Rolling restart**, 10 clients, 50/50 read and write for 200 s; node 1 restarts, then node 2 after node 1 is ready. Post: Table 10.

| Source | Requests | Failed | p50 | p99 | max |
| --- | --- | --- | --- | --- | --- |
| 1.0.8 (the post) | 283,726 | 40,494 (14.3%) | | | |
| 1.0.9-rc.2, run 1 | 231,655 | 3 (0.0013%) | 9.3 | 20.1 | 1,005.5 |
| 1.0.9-rc.2, run 2 | 228,644 | 0 | 9.2 | 20.9 | 1,071.5 |

The 3 failures were `other side closed`, while a node drained. The load balancer retries only requests it could not send, so it does not resend a request a node may have run. Each node was ready again 12.4 to 13.9 s after its restart.

</details>
