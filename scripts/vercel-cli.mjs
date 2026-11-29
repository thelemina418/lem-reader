// scripts/vercel-cli.mjs — `node scripts/vercel-cli.mjs <command> [args…]`
// runs any Vercel CLI command (pull, build, deploy, alias, promote, …) with
// the raised stack. The deploy workflow (.github/workflows/deploy.yml) goes
// through this so CI and the emergency path share one spawn.
import { runVercel } from "./lib/vercel-cli.mjs";

process.exit(runVercel(process.argv.slice(2)));
