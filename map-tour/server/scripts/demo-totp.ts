import { computeTotpFromCredentialsFile } from '../src/iam/demoRoleAccounts.js';

function parseArgs(argv: string[]): { credentialsFile: string; email: string } {
  let credentialsFile = '';
  let email = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--credentials-file' && argv[i + 1]) {
      credentialsFile = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--credentials-file=')) {
      credentialsFile = arg.slice('--credentials-file='.length);
    } else if (arg === '--email' && argv[i + 1]) {
      email = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length);
    }
  }

  if (!credentialsFile || !email) {
    throw new Error(
      'Usage: npm run demo:totp -- --credentials-file <path-outside-repo> --email <account-email>',
    );
  }

  return { credentialsFile, email };
}

async function main() {
  const { credentialsFile, email } = parseArgs(process.argv.slice(2));
  const result = await computeTotpFromCredentialsFile(credentialsFile, email);
  console.log(`Email: ${result.email}`);
  console.log(`Code: ${result.code}`);
  console.log(`Expires in: ${result.secondsRemaining}s`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
