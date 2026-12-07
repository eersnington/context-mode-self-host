// A small Worker that uses each Cloudflare feature the Context Mode Gateway uses.
//
// POST/GET /api/t/:tenant/settings   SQLite Durable Object (tenant settings)
// POST/GET /api/t/:tenant/usage      SQLite Durable Object (usage ledger) with an alarm roll-up
// POST     /api/t/:tenant/docs       SQLite Durable Object with an FTS5 index
// GET      /api/t/:tenant/search?q=  full-text search in that index
// PUT/GET  /api/kv/:key              KV
// PUT/GET  /api/r2/:key              R2, stored in RustFS
// GET      /api/cron                 last scheduled() run, written to KV by the cron trigger
// POST     /api/run                  runs the request body as a Dynamic Worker (Worker Loader)
// GET      /api/fetch?url=           outbound fetch, through HTTPS_PROXY when it is set
// GET      /api/version              whether the MODEL_API_KEY secret is set
// GET      /                         static assets from public/
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class TenantSettings extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
	}

	put(settings) {
		for (const [key, value] of Object.entries(settings)) {
			this.ctx.storage.sql.exec("INSERT OR REPLACE INTO settings VALUES (?, ?)", key, JSON.stringify(value));
		}
		return this.get();
	}

	get() {
		const rows = this.ctx.storage.sql.exec("SELECT key, value FROM settings").toArray();
		return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)]));
	}
}

// Each write appends a row and sets an alarm. The alarm sums the rows into `rollup`,
// so the roll-up shows that the alarm ran.
export class UsageLedger extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS usage (at INTEGER NOT NULL, tokens INTEGER NOT NULL)");
		ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS rollup (id INTEGER PRIMARY KEY, tokens INTEGER NOT NULL, at INTEGER NOT NULL)");
	}

	async record(tokens) {
		this.ctx.storage.sql.exec("INSERT INTO usage VALUES (?, ?)", Date.now(), tokens);
		if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 5_000);
		return this.get();
	}

	async alarm() {
		const { tokens } = this.ctx.storage.sql.exec("SELECT coalesce(sum(tokens), 0) AS tokens FROM usage").one();
		this.ctx.storage.sql.exec("INSERT OR REPLACE INTO rollup VALUES (1, ?, ?)", tokens, Date.now());
	}

	get() {
		const { tokens } = this.ctx.storage.sql.exec("SELECT coalesce(sum(tokens), 0) AS tokens FROM usage").one();
		const rollup = this.ctx.storage.sql.exec("SELECT tokens, at FROM rollup").toArray()[0] ?? null;
		return { tokens, rollup };
	}
}

export class SearchIndex extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		ctx.storage.sql.exec("CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(body)");
	}

	add(body) {
		this.ctx.storage.sql.exec("INSERT INTO docs (body) VALUES (?)", body);
	}

	search(query) {
		return this.ctx.storage.sql
			.exec("SELECT body FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 10", query)
			.toArray()
			.map((row) => row.body);
	}
}

// The Dynamic Worker's only way out. Its fetch() calls arrive here, so they use the
// parent's HTTPS_PROXY, and the parent decides which hosts it may reach.
export class Egress extends WorkerEntrypoint {
	fetch(request) {
		const { host } = new URL(request.url);
		if (!this.ctx.props.allow.includes(host)) return new Response(`egress to ${host} denied`, { status: 403 });
		return fetch(request);
	}
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		const path = url.pathname.split("/").slice(2);
		const route = `${request.method} ${path[0] === "t" ? `t/${path[2]}` : path[0]}`;
		const key = path[1];

		switch (route) {
			case "POST t/settings":
				return Response.json(await env.SETTINGS.getByName(key).put(await request.json()));
			case "GET t/settings":
				return Response.json(await env.SETTINGS.getByName(key).get());
			case "POST t/usage":
				return Response.json(await env.USAGE.getByName(key).record(Number(url.searchParams.get("tokens") ?? 1)));
			case "GET t/usage":
				return Response.json(await env.USAGE.getByName(key).get());
			case "POST t/docs":
				await env.SEARCH.getByName(key).add(await request.text());
				return new Response("ok");
			case "GET t/search":
				return Response.json(await env.SEARCH.getByName(key).search(url.searchParams.get("q")));
			case "PUT kv":
				await env.KV.put(key, await request.text());
				return new Response("ok");
			case "GET kv":
			case "GET r2": {
				const value = path[0] === "kv" ? await env.KV.get(key) : (await env.FILES.get(key))?.body;
				return value == null ? new Response("not found", { status: 404 }) : new Response(value);
			}
			case "PUT r2":
				await env.FILES.put(key, request.body);
				return new Response("ok");
			case "GET cron":
				return new Response((await env.KV.get("cron:last")) ?? "never");
			case "POST run": {
				const worker = env.LOADER.load({
					compatibilityDate: "2025-09-02",
					mainModule: "main.js",
					modules: { "main.js": await request.text() },
					globalOutbound: ctx.exports.Egress({ props: { allow: ["example.com"] } }),
				});
				return worker.getEntrypoint().fetch(request.url);
			}
			case "GET fetch": {
				const response = await fetch(url.searchParams.get("url"));
				return Response.json({ status: response.status });
			}
			case "GET version":
				return Response.json({ secret: env.MODEL_API_KEY ? "set" : "missing" });
		}
		return new Response("not found", { status: 404 });
	},

	async scheduled(controller, env) {
		await env.KV.put("cron:last", new Date(controller.scheduledTime).toISOString());
	},
};
