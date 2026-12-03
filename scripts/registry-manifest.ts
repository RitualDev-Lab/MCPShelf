import crypto from 'node:crypto';

export interface ManifestSignatureBlock {
  algorithm: 'ed25519';
  keyId: string;
  signedAt: string;
  payloadSha256: string;
  signature: string;
}

export interface SignedRegistryManifest<T extends Record<string, any> = Record<string, any>> {
  $schema: string;
  version: string;
  apiVersion: string;
  updatedAt: string;
  totalServers: number;
  categories: string[];
  semanticTags: string[];
  servers: any[];
  signature?: ManifestSignatureBlock;
  extra?: T;
}

function canonicalPayloadForSigning(manifest: Omit<SignedRegistryManifest, 'signature'>): string {
  const { signature: _ignored, ...rest } = manifest as SignedRegistryManifest;
  return JSON.stringify({
    $schema: rest.$schema,
    version: rest.version,
    apiVersion: rest.apiVersion,
    updatedAt: rest.updatedAt,
    totalServers: rest.totalServers,
    categories: rest.categories,
    semanticTags: rest.semanticTags,
    servers: rest.servers,
  });
}

export function generateManifestSigningKeyPair(): {
  publicKeyPem: string;
  privateKeyPem: string;
  keyId: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyId = crypto
    .createHash('sha256')
    .update(publicKeyPem)
    .digest('hex')
    .slice(0, 16);
  return { publicKeyPem, privateKeyPem, keyId };
}

export function signRegistryManifest<T extends SignedRegistryManifest>(
  manifest: T,
  privateKeyPem: string,
  keyId = 'mcpshelf-registry-ed25519',
): T & { signature: ManifestSignatureBlock } {
  const canonical = canonicalPayloadForSigning(manifest);
  const payloadSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const sigBuf = crypto.sign(null, Buffer.from(payloadSha256, 'utf8'), privateKeyPem);
  return {
    ...manifest,
    signature: {
      algorithm: 'ed25519',
      keyId,
      signedAt: new Date().toISOString(),
      payloadSha256,
      signature: sigBuf.toString('base64'),
    },
  };
}

export function verifySignedRegistryManifest(
  manifest: SignedRegistryManifest,
  publicKeyPem: string,
): { valid: boolean; reason?: string; keyId?: string } {
  if (!manifest.signature) {
    return { valid: false, reason: 'Missing Ed25519 signature block on registry manifest' };
  }
  const { algorithm, payloadSha256, signature, keyId } = manifest.signature;
  if (algorithm !== 'ed25519') {
    return { valid: false, reason: `Unsupported signature algorithm: ${String(algorithm)}` };
  }
  const canonical = canonicalPayloadForSigning(manifest);
  const actualHash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  if (actualHash !== payloadSha256) {
    return { valid: false, reason: 'Manifest payload SHA-256 digest mismatch (tampered payload)' };
  }
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(payloadSha256, 'utf8'),
      publicKeyPem,
      Buffer.from(signature, 'base64'),
    );
    return ok ? { valid: true, keyId } : { valid: false, reason: 'Ed25519 signature verification failed' };
  } catch (err: any) {
    return { valid: false, reason: `Malformed key or signature: ${err.message}` };
  }
}
