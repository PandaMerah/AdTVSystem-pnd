import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TIER_FILES = {
  '1': [path.join(__dirname, 'tiers', 'tier1.test.mjs')],
  '2': [path.join(__dirname, 'tiers', 'tier2.test.mjs')],
  '3': [path.join(__dirname, 'tiers', 'tier3.test.mjs')],
  '4': [path.join(__dirname, 'tiers', 'tier4.test.mjs')],
  '5': [path.join(__dirname, 'tiers', 'tier5.test.mjs')],
};
TIER_FILES.all = [
  ...TIER_FILES['1'],
  ...TIER_FILES['2'],
  ...TIER_FILES['3'],
  ...TIER_FILES['4'],
];

function parseArgs(argv) {
  let tier = 'all';
  let selfCheck = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--self-check') {
      selfCheck = true;
    } else if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length);
    } else if (arg === '--tier') {
      if (i + 1 >= argv.length) {
        return { error: 'Missing value for --tier' };
      }
      tier = argv[i + 1];
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      return { help: true };
    } else {
      return { error: `Unknown argument: ${arg}` };
    }
  }

  if (!Object.prototype.hasOwnProperty.call(TIER_FILES, tier)) {
    return { error: `Invalid --tier value "${tier}". Expected 1, 2, 3, 4, 5, or all.` };
  }

  return { tier, selfCheck };
}

const parsed = parseArgs(process.argv.slice(2));
if (parsed.help) {
  console.log('Usage: node e2e-tests/run.mjs [--tier=1|2|3|4|5|all] [--self-check]');
  process.exit(0);
}
if (parsed.error) {
  console.error(`[adtv-e2e] Error: ${parsed.error}`);
  console.error('Usage: node e2e-tests/run.mjs [--tier=1|2|3|4|5|all] [--self-check]');
  process.exit(2);
}

const { tier, selfCheck } = parsed;
process.env.ADTV_E2E_MODE = selfCheck ? 'self-check' : 'target';

const files = TIER_FILES[tier];
console.log(
  `[adtv-e2e] Running tier=${tier} mode=${process.env.ADTV_E2E_MODE} files=${files.length}`
);

let passed = 0;
let failed = 0;
let skipped = 0;

const stream = run({
  files,
  concurrency: false,
});

stream.on('test:pass', (data) => {
  if (data.details?.type !== 'suite') {
    passed += 1;
  }
});

stream.on('test:fail', (data) => {
  if (data.details?.type !== 'suite') {
    failed += 1;
  }
});

stream.on('test:skip', (data) => {
  if (data.details?.type !== 'suite') {
    skipped += 1;
  }
});

stream.compose(spec).pipe(process.stdout);

await new Promise((resolve) => {
  stream.on('end', resolve);
  stream.on('close', resolve);
});

const total = passed + failed + skipped;
console.log(
  `\n[adtv-e2e] Summary (tier=${tier}, mode=${process.env.ADTV_E2E_MODE}): passed=${passed}, failed=${failed}, skipped=${skipped}, total=${total}`
);

if (failed > 0 || total === 0 || passed === 0) {
  process.exitCode = 1;
} else {
  process.exitCode = 0;
}
