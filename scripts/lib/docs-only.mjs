// The docs-only classifier for the required Lemcentre gates (ci.yml
// `e2e-reference`, factory-validation.yml). A change is docs-only when every
// changed path is on this explicit allowlist. Anything else, including an
// empty list (the diff could not be computed or is unknown), is NOT docs-only
// and gets the full gate. Never widen this to "any *.md": markdown also lives
// in fixtures and in content the app imports.

const DOCS_DIRS = ["docs/", ".planning/"];

const ROOT_DOCS = new Set([
  "AGENTS.md",
  "CHANGELOG.md",
  "CODING_STANDARDS.md",
  "CONTEXT.md",
  "CONTRIBUTING.md",
  "DESIGN.md",
  "GLOSSARY.md",
  "PRODUCT.md",
  "README.md",
  "SECURITY.md",
]);

/** @param {string} path */
export function isDocsPath(path) {
  if (ROOT_DOCS.has(path)) return true;
  return DOCS_DIRS.some((dir) => path.startsWith(dir));
}

/** @param {readonly string[]} paths */
export function isDocsOnly(paths) {
  const changed = paths.map((p) => p.trim()).filter((p) => p.length > 0);
  return changed.length > 0 && changed.every(isDocsPath);
}
