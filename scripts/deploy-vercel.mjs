// scripts/deploy-vercel.mjs — the emergency-only path (`npm run deploy:vercel`):
// a person builds and deploys straight to Production from this checkout, only
// when the pipeline is broken and Instant Rollback isn't enough. Normal deploys
// run from .github/workflows/deploy.yml (ADR 0013). When and how, plus putting
// the pipeline back afterwards: ops/release/README.md. Agents never run this.
import { runVercel } from "./lib/vercel-cli.mjs";

process.exit(runVercel(["deploy", "--prod", "--yes", ...process.argv.slice(2)]));
