import readline from 'node:readline';
import { Writable } from 'node:stream';
import { pool } from '../src/db.js';
import { bootstrapOwner } from '../src/iam/bootstrapOwner.js';

interface CliArgs {
  email: string;
  fullName: string;
  allowProduction: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  let email = '';
  let fullName = '';
  let allowProduction = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' && argv[i + 1]) {
      email = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length);
    } else if (arg === '--full-name' && argv[i + 1]) {
      fullName = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--full-name=')) {
      fullName = arg.slice('--full-name='.length);
    } else if (arg === '--i-understand-this-is-production') {
      allowProduction = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: npm run iam:bootstrap-owner -- --email <email> --full-name "<name>" [--i-understand-this-is-production]\n' +
          'Password is read from IAM_BOOTSTRAP_PASSWORD env var or interactive hidden prompt.',
      );
      process.exit(0);
    }
  }

  if (!email.trim()) {
    throw new Error('Missing required argument: --email <email>');
  }
  if (!fullName.trim()) {
    throw new Error('Missing required argument: --full-name "<full name>"');
  }

  return {
    email: email.trim(),
    fullName: fullName.trim(),
    allowProduction,
  };
}

async function promptHiddenPassword(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      'IAM_BOOTSTRAP_PASSWORD is not set and stdin is not an interactive TTY.',
    );
  }

  let muted = false;
  const mutableStdout = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        process.stdout.write(chunk, encoding);
      }
      callback();
    },
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true,
  });

  return new Promise<string>((resolve, reject) => {
    rl.on('error', reject);
    rl.question(promptText, (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

async function resolvePassword(): Promise<string> {
  const fromEnv = process.env.IAM_BOOTSTRAP_PASSWORD;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) {
    return fromEnv;
  }
  const first = await promptHiddenPassword('Owner password (10-128 chars): ');
  const confirm = await promptHiddenPassword('Confirm password: ');
  if (first !== confirm) {
    throw new Error('Passwords do not match.');
  }
  return first;
}

async function main(): Promise<void> {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (process.env.NODE_ENV === 'production' && !args.allowProduction) {
      throw new Error(
        'Refusing to run Owner bootstrap when NODE_ENV=production. Pass --i-understand-this-is-production to override.',
      );
    }

    const password = await resolvePassword();
    const result = await bootstrapOwner(pool, {
      email: args.email,
      fullName: args.fullName,
      password,
      allowProduction: args.allowProduction,
    });

    console.log(
      `OWNER bootstrapped successfully: userId=${result.userId} email=${result.emailNormalized} grantId=${result.grantId}`,
    );
  } catch (error) {
    console.error(
      'bootstrap-owner failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

void main();
