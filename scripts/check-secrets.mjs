import fs from "node:fs";
import { execSync } from "node:child_process";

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
    if (text.includes(val)) {
      console.error(`SECRET_LEAK: ${key} value found in ${file}`);
      hits++;
    }
  }
}

// Verify .env is ignored by git
try {
  execSync("git check-ignore -q .env");
} catch {
  console.error("GITIGNORE_ERROR: .env is NOT ignored by git!");
  process.exit(1);
}

console.log(
  `Secret scan finished: checked ${files.length} files against ${secrets.length} real env values; hits=${hits}; .env ignored=true`
);
if (hits > 0) process.exit(1);
