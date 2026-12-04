// Typechecks the self-contained ```ts blocks in README.md and docs/api/*.md.
// A block is checked when it imports @sftinc/openrouter-agent and nothing but
// that, zod and node:* modules. Run by `npm run typecheck`.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const out = "tmp/doc-snippets";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const pages = [["README", "README.md"]];
for (const f of readdirSync("docs/api").sort()) {
  if (f.endsWith(".md") && f !== "CLAUDE.md")
    pages.push([`api-${f.slice(0, -3)}`, `docs/api/${f}`]);
}

let total = 0;
let checked = 0;
for (const [name, file] of pages) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/^```(?:ts|typescript)\r?\n([\s\S]*?)^```/gm)) {
    total++;
    const sources = [...m[1].matchAll(/^\s*import\b[^;]*?from\s*["']([^"']+)["']/gm)].map(
      (s) => s[1],
    );
    const allowed = (s) => s === "@sftinc/openrouter-agent" || s === "zod" || s.startsWith("node:");
    if (!sources.includes("@sftinc/openrouter-agent") || !sources.every(allowed)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    writeFileSync(`${out}/${name}-L${line}.ts`, m[1]);
    checked++;
  }
}

writeFileSync(`${out}/package.json`, JSON.stringify({ type: "module" }));
copyFileSync("scripts/doc-snippets.d.ts", `${out}/globals.d.ts`);
writeFileSync(
  `${out}/tsconfig.json`,
  JSON.stringify({
    extends: "../../tsconfig.json",
    compilerOptions: {
      noEmit: true,
      rootDir: "../..",
      paths: { "@sftinc/openrouter-agent": ["../../src/index.ts"] },
    },
    include: ["*.ts", "../../src/**/*.ts"],
  }),
);

console.log(`doc snippets: checked ${checked} of ${total} ts blocks`);
if (checked === 0) {
  console.error("doc snippets: no block matched; the fence or import pattern is wrong");
  process.exit(1);
}
const r = spawnSync("npx", ["tsc", "-p", out], { stdio: "inherit" });
process.exit(r.status ?? 1);
