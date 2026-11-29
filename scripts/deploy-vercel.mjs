// scripts/deploy-vercel.mjs — the emergency path (`npm run deploy:vercel`):
// build and deploy straight to Production from this checkout. Normal deploys
// run from GitHub Actions (.github/workflows/deploy.yml, ADR 0013): Next on
// every push to main, Production only by promoting a published Release.
// Agents never run this.
import { runVercel } from "./lib/vercel-cli.mjs";

process.exit(runVercel(["deploy", "--prod", "--yes", ...process.argv.slice(2)]));
