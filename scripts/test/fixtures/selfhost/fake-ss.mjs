#!/usr/bin/env node
// A fake `ss` for scripts/test/selfhost-ctl.test.mjs (#40): the install port check must not depend on what the test
// host listens on. Records every invocation in $FAKE_DOCKER_LOG with an `ss` prefix. `ss -ltnH "sport = :<port>"`
// prints one listener line when <port> is in $FAKE_SS_BUSY (comma-separated), and nothing otherwise.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_DOCKER_LOG, `ss ${args.join(' ')}\n`);
const busy = new Set((process.env.FAKE_SS_BUSY ?? '').split(',').filter(Boolean));
const port = /sport = :(\d+)/.exec(args.join(' '))?.[1];
if (port !== undefined && busy.has(port)) {
  process.stdout.write(`LISTEN 0      4096         0.0.0.0:${port}      0.0.0.0:*\n`);
}
process.exit(0);
