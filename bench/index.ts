// Load scenarios from the Context Mode self-host post, against the example Worker in app/.
// Run: node --experimental-strip-types bench/index.ts <scenario> [args]  (BASE defaults to http://lb:8080)
//
//   version|do_read|do_write <n> <clients>   latency, over 50 tenants
//   mix <seconds> <clients>                  50/50 read and write, closed loop
//   scale <tenants> <clients>                each fresh tenant writes 3 SQLite objects
//   writer <seconds> <clients>               fresh tenant per write, then reads back every acked write
const base = process.env.BASE ?? "http://lb:8080";
const [scenario, a = "2000", b = "10"] = process.argv.slice(2);
const run = Date.now().toString(36);
const tenant = (i: number) => `t${i % 50}`;

type Result = { ok: boolean; ms: number; at: number; error?: string };

async function call(path: string, body?: string): Promise<Result> {
	const start = performance.now();
	try {
		const res = await fetch(base + path, { signal: AbortSignal.timeout(60_000), ...(body === undefined ? {} : { method: "POST", body }) });
		await res.text();
		return { ok: res.ok, ms: performance.now() - start, at: Date.now(), ...(res.ok ? {} : { error: String(res.status) }) };
	} catch (error) {
		return { ok: false, ms: performance.now() - start, at: Date.now(), error: String((error as Error).cause ?? error) };
	}
}

// Runs `job(i)` on `clients` loops until `more(i)` is false.
async function pool(clients: number, more: (i: number) => boolean, job: (i: number) => Promise<Result>) {
	const results: Result[] = [];
	let next = 0;
	await Promise.all(
		Array.from({ length: clients }, async () => {
			while (more(next)) results.push(await job(next++));
		}),
	);
	return results;
}

function summary(results: Result[], seconds: number) {
	const ms = results.map((r) => r.ms).sort((x, y) => x - y);
	const pct = (p: number) => +ms[Math.max(0, Math.ceil((p / 100) * ms.length) - 1)].toFixed(1);
	const failed = results.filter((r) => !r.ok);
	const errors: Record<string, number> = {};
	for (const r of failed) errors[r.error!] = (errors[r.error!] ?? 0) + 1;
	return {
		n: results.length,
		errors: failed.length,
		p50: pct(50),
		p95: pct(95),
		p99: pct(99),
		max: pct(100),
		rps: Math.round(results.length / seconds),
		error_kinds: errors,
		outage_s: failed.length ? (failed.at(-1)!.at - failed[0].at) / 1000 : 0,
	};
}

const write = (t: string, i: number) => call(`/api/t/${t}/settings`, JSON.stringify({ v: i }));
const read = (t: string) => call(`/api/t/${t}/settings`);
const start = Date.now();
const elapsed = () => (Date.now() - start) / 1000;
const until = (seconds: number) => () => elapsed() < seconds;
let out: object;

switch (scenario) {
	case "version":
	case "do_read":
	case "do_write": {
		for (let i = 0; i < 50; i++) await write(tenant(i), 0); // warm the 50 tenants
		const job = { version: () => call("/api/version"), do_read: (i: number) => read(tenant(i)), do_write: (i: number) => write(tenant(i), i) }[scenario];
		const t0 = Date.now();
		const results = await pool(+b, (i) => i < +a, job);
		out = summary(results, (Date.now() - t0) / 1000);
		break;
	}
	case "mix":
		out = summary(await pool(+b, until(+a), (i) => (i % 2 ? read(tenant(i)) : write(tenant(i), i))), +a);
		break;
	case "scale": {
		const results = await pool(+b, (i) => i < +a, async (i) => {
			const t = `scale-${run}-${i}`;
			const parts = await Promise.all([write(t, i), call(`/api/t/${t}/usage?tokens=1`, ""), call(`/api/t/${t}/docs`, `tenant ${i}`)]);
			const bad = parts.find((p) => !p.ok);
			return { ok: !bad, ms: Math.max(...parts.map((p) => p.ms)), at: Date.now(), ...(bad ? { error: bad.error } : {}) };
		});
		out = { tenants: +a, ok: results.filter((r) => r.ok).length, seconds: elapsed(), ...summary(results, elapsed()) };
		break;
	}
	case "writer": {
		const acked: number[] = [];
		const results = await pool(+b, until(+a), async (i) => {
			const r = await write(`kill-${run}-${i}`, i);
			if (r.ok) acked.push(i);
			return r;
		});
		// Read back every acknowledged write, 16 at a time: each read wakes one tenant's Durable Object.
		const lost: number[] = [];
		const queue = [...acked];
		await Promise.all(
			Array.from({ length: 16 }, async () => {
				for (let i = queue.pop(); i !== undefined; i = queue.pop()) {
					const res = await fetch(`${base}/api/t/kill-${run}-${i}/settings`, { signal: AbortSignal.timeout(60_000) }).then((r) => r.json()).catch(() => ({}));
					if (res.v !== i) lost.push(i);
				}
			}),
		);
		out = { attempted: results.length, acked: acked.length, lost: lost.length, ...summary(results, +a) };
		break;
	}
	default:
		throw new Error(`unknown scenario ${scenario}`);
}
console.log(JSON.stringify({ scenario, args: [a, b], ...out }));
