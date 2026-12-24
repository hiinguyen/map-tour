import { pool } from '../src/db.js';
import { operatorResetMfa } from '../src/iam/operatorRecovery.js';

interface CliArgs {
  email: string;
  allowProduction: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  let email = '';
  let allowProduction = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' && argv[i + 1]) {
      email = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length);
    } else if (arg === '--i-understand-this-is-production') {
      allowProduction = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npm run iam:reset-mfa -- --email <email> [--i-understand-this-is-production]',
      );
      process.exit(0);
    }
  }

  if (!email.trim()) {
    throw new Error('Missing required argument: --email <email>');
  }

  return {
    email: email.trim(),
    allowProduction,
  };
}

async function main(): Promise<void> {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (process.env.NODE_ENV === 'production' && !args.allowProduction) {
      throw new Error(
        'Refusing to run iam:reset-mfa when NODE_ENV=production. Pass --i-understand-this-is-production to override.',
      );
    }

    const result = await operatorResetMfa(pool, {
      email: args.email,
      allowProduction: args.allowProduction,
    });

    console.log(
      `MFA reset completed: userId=${result.userId} email=${result.emailNormalized} revokedFactors=${result.revokedFactors} revokedSessions=${result.revokedSessions}`,
    );
  } catch (error) {
    console.error(
      'iam:reset-mfa failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

void main();
