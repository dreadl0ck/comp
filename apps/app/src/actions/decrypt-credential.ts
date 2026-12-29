'use server';

import { decrypt, type EncryptedData } from '@/lib/encryption';
import { auth } from '@/utils/auth';
import { headers } from 'next/headers';

/** For the platform admin's integration page. */
export async function decryptCredential(encrypted: EncryptedData): Promise<string> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (session?.user?.role !== 'admin') {
    throw new Error('Unauthorized');
  }
  return decrypt(encrypted);
}
