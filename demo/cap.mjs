// Run a shell command, record its output chunks with timings, save as a replayable cast.
// usage: node cap.mjs <out.json> <display command> -- <real command>
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const [out, shown, sep, ...real] = process.argv.slice(2);
const t0 = Date.now();
const events = [];
const p = spawn("bash", ["-lc", real.join(" ")], { cwd: process.cwd(), env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" } });
const on = (d) => {
  const s = d.toString();
  process.stdout.write(s);
  events.push([(Date.now() - t0) / 1000, s]);
};
p.stdout.on("data", on);
p.stderr.on("data", on);
p.on("close", (code) => {
  writeFileSync(out, JSON.stringify({ command: shown, code, seconds: (Date.now() - t0) / 1000, events }, null, 1));
  console.error(`\n[cap] exit ${code} in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${out}`);
});
