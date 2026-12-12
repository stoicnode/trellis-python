#!/usr/bin/env bun
/**
 * One more juror for the APOSD gold set, run through OpenRouter (opt-in network use; needs
 * OPENROUTER_API_KEY). Sends only blinded code excerpts, never the key file. Research only.
 * usage: aposd-gold-openrouter-juror.ts --labels <json> --out-dir <dir> --name <juror> --model <slug> [--max-usd 1]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { labelFileSchema } from "../src/research/gold-sampling.ts";

const CHUNK = 13;
const answerSchema = z.record(z.string(), z.enum(["yes", "no", "unsure"]));
const responseSchema = z.object({
	choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
	usage: z.object({ cost: z.number().optional() }).optional(),
});

const SYSTEM = [
	"You are one juror labelling code-design findings.",
	"For every item answer yes if the answer to its question is clearly yes for the code shown,",
	"no if clearly no, unsure if you cannot tell from the excerpt.",
	"Judge on the code only. Many items are fine code: do not say yes by default.",
	"Reply with only a JSON object mapping each blindId to yes, no or unsure.",
].join(" ");

function argument(args: string[], name: string, fallback?: string): string {
	const value = args[args.indexOf(name) + 1];
	if (args.indexOf(name) >= 0 && value !== undefined) return value;
	if (fallback !== undefined) return fallback;
	throw new Error(`missing ${name}`);
}

async function ask(
	apiKey: string,
	model: string,
	items: unknown,
): Promise<{ labels: Record<string, string>; cost: number }> {
	for (let attempt = 1; attempt <= 3; attempt++) {
		const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
			method: "POST",
			headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
			body: JSON.stringify({
				model,
				temperature: 0,
				response_format: { type: "json_object" },
				usage: { include: true },
				messages: [
					{ role: "system", content: SYSTEM },
					{ role: "user", content: JSON.stringify(items) },
				],
			}),
		});
		if (!res.ok) continue;
		const body = responseSchema.parse(await res.json());
		const parsed = answerSchema.safeParse(JSON.parse(body.choices[0]?.message.content ?? "{}"));
		if (parsed.success) return { labels: parsed.data, cost: body.usage?.cost ?? 0 };
	}
	throw new Error("juror call failed after 3 attempts");
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const apiKey = process.env.OPENROUTER_API_KEY;
	if (apiKey === undefined || apiKey === "") throw new Error("OPENROUTER_API_KEY is not set");
	const file = labelFileSchema.parse(
		JSON.parse(readFileSync(resolve(argument(args, "--labels")), "utf8")),
	);
	const outDir = resolve(argument(args, "--out-dir"));
	const name = argument(args, "--name");
	const model = argument(args, "--model");
	const cap = Number(argument(args, "--max-usd", "1"));
	const items = file.items.map((i) => ({
		blindId: i.blindId,
		kind: i.kind,
		question: i.question,
		focus: i.focus,
		repository: i.repository,
		path: i.path,
		excerpt: i.excerpt,
	}));
	let spent = 0;
	for (let start = 0, n = 0; start < items.length; start += CHUNK, n++) {
		if (spent >= cap) throw new Error(`spend cap $${cap} reached after ${n} chunks`);
		const chunk = items.slice(start, start + CHUNK);
		const { labels, cost } = await ask(apiKey, model, chunk);
		spent += cost;
		const out = Object.fromEntries(chunk.map((i) => [i.blindId, labels[i.blindId] ?? "unsure"]));
		writeFileSync(join(outDir, `${name}-${n}.json`), JSON.stringify(out));
	}
	console.error(`done: ${items.length} items, $${spent.toFixed(4)} reported by OpenRouter`);
}

await main();
