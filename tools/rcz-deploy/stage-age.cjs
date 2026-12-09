// Stage for PR #239 (RCZ driverAge): production copy + ONLY the files changed by the PR.
// Keeps everything else exactly as in production (e.g. the Premtimi catalogue version).
// Usage (Windows, from the repo checkout of branch fix/rcz-driver-age-no-dob):
//   node tools/rcz-deploy/stage-age.cjs <prodCopyDir> <stageDir>
// <prodCopyDir> = a `supabase functions download <fn>` workdir (contains supabase/functions/...).
// Stops (exit 1) if a file to be replaced differs in production from main before the PR:
// then production has changes this PR does not know about, and nothing is staged.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), {execFileSync} = require('child_process');
const [prod, stage] = process.argv.slice(2);
if (!prod || !stage) { console.error('usage: node stage-age.cjs <prodCopyDir> <stageDir>'); process.exit(2); }
const BASE = 'bc3fd741b5546dd76b02a68fc2a1ea6f00feb1a8'; // main before PR #239
const CHANGED = ['_shared/api-provider-fulfillment.ts', '_shared/rentacarzone-catalog.mjs', '_shared/rentacarzone-fulfillment.mjs',
  '_shared/rentacarzone-options.mjs', 'create-booking-request/index.ts'];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fnRoot = d => fs.existsSync(path.join(d, 'supabase', 'functions')) ? path.join(d, 'supabase', 'functions') : d;
const src = fnRoot(prod);
if (fs.existsSync(stage)) { console.error('stage dir exists, choose a new one'); process.exit(2); }
fs.cpSync(prod, stage, {recursive: true});
const dst = fnRoot(stage);
const repo = path.resolve(__dirname, '..', '..', 'supabase', 'functions');
let replaced = 0, problems = [];
for (const rel of CHANGED) {
  const p = path.join(src, rel);
  if (!fs.existsSync(p)) continue; // not part of this function's bundle
  const before = execFileSync('git', ['show', `${BASE}:supabase/functions/${rel}`]);
  const prodNow = fs.readFileSync(p);
  const lf = b => Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n')); // earlier Windows deploys stored CRLF; content must match
  if (sha(lf(prodNow)) !== sha(lf(before))) { problems.push(rel); continue; }
  fs.writeFileSync(path.join(dst, rel), execFileSync('git', ['show', `HEAD:supabase/functions/${rel}`])); replaced++;
  console.log('replaced', rel, sha(fs.readFileSync(path.join(dst, rel))).slice(0, 16));
}
if (problems.length) { console.error('STOP: production differs from main before the PR in: ' + problems.join(', ')); fs.rmSync(stage, {recursive: true}); process.exit(1); }
const manifest = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f);
  if (fs.statSync(p).isDirectory()) walk(p); else manifest.push(sha(fs.readFileSync(p)) + '  ' + path.relative(stage, p).split(path.sep).join('/')); } })(stage);
fs.writeFileSync(path.join(stage, 'MANIFEST.sha256'), manifest.sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n') + '\n');
console.log(`OK: ${replaced} file(s) replaced, ${manifest.length} files in ${stage} (MANIFEST.sha256)`);
