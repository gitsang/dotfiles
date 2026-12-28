#!/usr/bin/env node
// pi-web CLI entry point. The implementation lives in ../src/cli.ts and is run
// directly by Node's native TypeScript stripping (erasable syntax only).
import { runCli } from "../src/cli.ts";

// Piping `pi-web status | head` closes stdout early; ignore EPIPE instead of crashing.
for (const stream of [process.stdout, process.stderr]) {
	stream.on("error", (error) => {
		if (error && error.code === "EPIPE") process.exit(0);
	});
}

runCli(process.argv.slice(2));
