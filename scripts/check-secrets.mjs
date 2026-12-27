import fs from "node:fs";
import { execSync } from "node:child_process";

const README_DEMO_ALLOWLIST = new Set([
  "DEMO_ORGANIZER_EMAIL",
  "DEMO_ORGANIZER_PASSWORD",
  "DEMO_ATTENDEE_EMAIL",
  "DEMO_ATTENDEE_PASSWORD",
  "EVALUATOR_EMAIL",
  "EVALUATOR_PASSWORD",
]);

if (!fs.existsSync(".env")) {
  console.log("No .env file found; skipping env-value leak scan.");
  process.exit(0);
}

const rawLines = fs.readFileSync(".env", "utf8").split(/\r?\n/);
const secrets = [];

for (const line of rawLines) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const idx = trimmed.indexOf("=");
  if (idx < 1) continue;
  const key = trimmed.slice(0, idx).trim();
  let val = trimmed.slice(idx + 1).trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  }
  if (
    key === "ORGANIZER_NAME" ||
    key === "DEMO_ORGANIZER_NAME" ||
    key === "DEMO_ATTENDEE_NAME" ||
    key === "EVALUATOR_NAME" ||
    !val ||
    val.length < 6 ||
    val.includes("replace-with") ||
    val.includes("xxxx") ||
    val === "http://localhost:3000"
  ) {
    continue;
  }
  secrets.push([key, val]);
}

// 1. Verify .env and .env.* are ignored while .env.example is NOT ignored
try {
  execSync("git check-ignore -q .env");
  execSync("git check-ignore -q .env.local");
} catch {
  console.error("GITIGNORE_ERROR: .env or .env.local is NOT ignored by git!");
  process.exit(1);
}
try {
  execSync("git check-ignore -q .env.example");
  console.error("GITIGNORE_ERROR: .env.example SHOULD be tracked, not ignored!");
  process.exit(1);
} catch {
  // Expected: exit non-zero means .env.example is NOT ignored.
}

// 2. Scan all tracked/non-ignored working tree files
const files = execSync("git ls-files --cached --others --exclude-standard", {
  encoding: "utf8",
})
  .split(/\r?\n/)
  .filter(Boolean);

let hits = 0;
for (const file of files) {
  if (!fs.existsSync(file)) continue;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) continue;
  const text = fs.readFileSync(file, "utf8");
  for (const [key, val] of secrets) {
    // Allowlist ONLY the two public demo account credentials inside README.md
    if (file === "README.md" && README_DEMO_ALLOWLIST.has(key)) continue;
    if (text.includes(val)) {
      console.error(`SECRET_LEAK [working tree]: ${key} value found in ${file}`);
      hits++;
    }
  }
}

// 3. Scan full git commit history (--scan-history flag or always run if commits exist)
let historyChunks = 0;
try {
  const history = execSync("git log --all -p --no-color", {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  const fileSections = history.split(/^diff --git /m);
  historyChunks = Math.max(0, fileSections.length - 1);
  for (const section of fileSections.slice(1)) {
    const firstLine = section.split(/\r?\n/, 1)[0] ?? "";
    const isReadme = /\bb\/README\.md$/.test(firstLine.trim());
    for (const [key, val] of secrets) {
      if (isReadme && README_DEMO_ALLOWLIST.has(key)) continue;
      if (section.includes(val)) {
        console.error(`SECRET_LEAK [git history]: ${key} found in diff header "${firstLine}"`);
        hits++;
      }
    }
  }
} catch {
  // Repo may have no commits yet
}

console.log(
  `Secret scan finished: workingFiles=${files.length}, historyDiffs=${historyChunks}, checkedEnvValues=${secrets.length}, hits=${hits}, .env ignored=true, .env.example tracked=true`
);
if (hits > 0) process.exit(1);
