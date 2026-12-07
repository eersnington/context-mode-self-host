# AGENTS.md

This repo runs a Cloudflare Workers app (the Context Mode Gateway, or the example in `app/`) on OpenOrange and Rivet Engine with Docker Compose. Follow these rules when you deploy it for production or change the stack.

## Where things are

| To change | Edit |
| --- | --- |
| The Worker | `app/`, or set `APP_DIR` in `.env` to the gateway checkout |
| Versions, services, env | `compose.yaml` |
| Engine settings | `stack/engine.json` |
| Load balancer | `stack/haproxy.cfg` |
| Node image | `stack/node.Dockerfile` |

## Before production

This repo is a single-machine test setup. For production, follow the OpenOrange Deploy guide and the Rivet self-hosting production checklists, plus these points they do not cover:

- **Health checks:** the app load balancer checks `GET /cdn-cgi/orange/ready`, and the Engine load balancer checks `GET /ready`. `/__version` and `/health` answer 200 while a node drains or an Engine cannot serve.
- **Pool first:** `pool-init` must create the `default` pool before a node starts, or the Engine refuses the node (`pool.not_found`).
- **`pegboard.node_lost_threshold`:** set `10000` in `stack/engine.json` (default `40000`). Calls to a dead node's Durable Objects wait about this long plus 5 s.
- **Dynamic Workers need x86-64.** On an arm64 host, the first Worker Loader call makes the node exit.
- **Separate machines:** move the Engines, the nodes and the object store apart, and replace the single RustFS with a replicated, versioned bucket.

## Verify

```sh
docker compose ps                                  # all services up; bucket-init and pool-init exited 0
curl -s localhost:8080/cdn-cgi/orange/ready        # ready
docker compose restart node-1                      # under load: 0 errors; wait for ready, then node-2
```

Sources: OpenOrange docs (Deploy, Production checklist), Rivet self-hosting docs (control plane and node production checklists, storage), and our measurements on Azure with OpenOrange 1.0.9-rc.2 and Engine 3.1.3-rc.1.
