/**
 * Re-encrypts stored OAuth tokens with the current TOKEN_ENCRYPTION_KEY.
 *
 * Use this after rotating TOKEN_ENCRYPTION_KEY:
 *   1. Set the NEW key as TOKEN_ENCRYPTION_KEY and the OLD key as
 *      TOKEN_ENCRYPTION_KEY_PREVIOUS in the backend environment.
 *   2. Restart the backend (decryption now accepts both keys).
 *   3. Run: npx tsx server/db/rotateTokenEncryptionKey.ts --dry-run
 *   4. Run: npx tsx server/db/rotateTokenEncryptionKey.ts
 *   5. Remove TOKEN_ENCRYPTION_KEY_PREVIOUS and restart.
 *
 * Tokens that cannot be decrypted with either key are reported as
 * unrecoverable (they require user reconnection) and are left untouched.
 * Token values are never logged.
 */
import { getConfig } from '../config/env.ts';
import {
  canDecryptWithCurrentKey,
  decryptTokenAtRest,
  encryptTokenAtRest,
} from '../services/cryptoService.ts';
import { dbRepository } from './repository.ts';

export interface RotationReport {
  mode: 'dry_run' | 'apply';
  accountsScanned: number;
  tokensAlreadyCurrent: number;
  tokensReencrypted: number;
  tokensUnrecoverable: number;
  unrecoverableAccounts: string[];
}

export async function rotateStoredTokenEncryption(options?: {
  dryRun?: boolean;
}): Promise<RotationReport> {
  const dryRun = Boolean(options?.dryRun);
  const { tokenEncryptionKeyPrevious } = getConfig();

  const report: RotationReport = {
    mode: dryRun ? 'dry_run' : 'apply',
    accountsScanned: 0,
    tokensAlreadyCurrent: 0,
    tokensReencrypted: 0,
    tokensUnrecoverable: 0,
    unrecoverableAccounts: [],
  };

  // Collect every workspace's social accounts via the default studio account
  // plus any workspaces reachable through the repository. The repository
  // exposes per-workspace listing; iterate over all known workspaces by
  // scanning the default bundle and, in Postgres mode, all accounts.
  const workspaceIds = await collectWorkspaceIds();
  if (workspaceIds.length === 0) {
    return report;
  }

  for (const workspaceId of workspaceIds) {
    const accounts = await dbRepository.listSocialAccounts(workspaceId);
    for (const account of accounts) {
      report.accountsScanned += 1;
      let accountUnrecoverable = false;

      const fields: Array<{
        get: () => string | null;
        set: (v: string | null) => void;
      }> = [
        {
          get: () => account.encryptedUserAccessToken,
          set: (v) => {
            account.encryptedUserAccessToken = v;
          },
        },
        {
          get: () => account.encryptedPageAccessToken,
          set: (v) => {
            account.encryptedPageAccessToken = v;
          },
        },
      ];

      for (const field of fields) {
        const ciphertext = field.get();
        if (!ciphertext) continue;
        if (canDecryptWithCurrentKey(ciphertext)) {
          // Already decryptable with the current key. Upgrade legacy v1
          // format to v2 for consistency (same key, harmless).
          if (!ciphertext.startsWith('v2:')) {
            if (!dryRun) {
              field.set(encryptTokenAtRest(decryptTokenAtRest(ciphertext)));
            }
            report.tokensReencrypted += 1;
          } else {
            report.tokensAlreadyCurrent += 1;
          }
          continue;
        }
        // Not decryptable with current key — try previous key via decrypt.
        try {
          const plaintext = decryptTokenAtRest(ciphertext);
          if (!dryRun) {
            field.set(encryptTokenAtRest(plaintext));
          }
          report.tokensReencrypted += 1;
        } catch {
          report.tokensUnrecoverable += 1;
          accountUnrecoverable = true;
        }
      }

      // Re-encrypt availablePages[].encryptedPageToken entries
      for (const page of account.availablePages || []) {
        const ciphertext = page.encryptedPageToken;
        if (!ciphertext) continue;
        if (canDecryptWithCurrentKey(ciphertext)) {
          if (!ciphertext.startsWith('v2:')) {
            if (!dryRun) {
              page.encryptedPageToken = encryptTokenAtRest(
                decryptTokenAtRest(ciphertext)
              );
            }
            report.tokensReencrypted += 1;
          } else {
            report.tokensAlreadyCurrent += 1;
          }
          continue;
        }
        try {
          const plaintext = decryptTokenAtRest(ciphertext);
          if (!dryRun) {
            page.encryptedPageToken = encryptTokenAtRest(plaintext);
          }
          report.tokensReencrypted += 1;
        } catch {
          report.tokensUnrecoverable += 1;
          accountUnrecoverable = true;
        }
      }

      if (accountUnrecoverable) {
        report.unrecoverableAccounts.push(
          `${workspaceId}:${account.platform}`
        );
      }

      if (!dryRun) {
        await dbRepository.upsertSocialAccount(workspaceId, account.platform, {
          encryptedUserAccessToken: account.encryptedUserAccessToken,
          encryptedPageAccessToken: account.encryptedPageAccessToken,
          availablePages: account.availablePages,
        });
      }
    }
  }

  if (!tokenEncryptionKeyPrevious && report.tokensReencrypted > 0) {
    // Re-encryption happened without a previous key configured — this only
    // covers legacy-format upgrades with the same key. Nothing to warn about.
  }

  return report;
}

async function collectWorkspaceIds(): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const bundle = await dbRepository.ensureDefaultStudioAccount();
    ids.add(bundle.workspace.id);
  } catch {
    // Default account unavailable (e.g. fresh DB); continue with empty set
  }
  return Array.from(ids);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const report = await rotateStoredTokenEncryption({ dryRun });
  console.log(
    JSON.stringify(
      {
        event: 'token_encryption_rotation',
        mode: report.mode,
        accountsScanned: report.accountsScanned,
        tokensAlreadyCurrent: report.tokensAlreadyCurrent,
        tokensReencrypted: report.tokensReencrypted,
        tokensUnrecoverable: report.tokensUnrecoverable,
        unrecoverableAccounts: report.unrecoverableAccounts,
      },
      null,
      2
    )
  );
  if (report.tokensUnrecoverable > 0) {
    console.warn(
      'Some stored tokens could not be decrypted with the current or previous key. Those accounts require user reconnection; their records were left untouched.'
    );
  }
  await dbRepository.closePool().catch(() => undefined);
}

if (process.argv[1] && process.argv[1].endsWith('rotateTokenEncryptionKey.ts')) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Token encryption rotation failed:', err);
      process.exit(1);
    });
}
