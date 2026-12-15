const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid grant encoding');
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

// The private key remains with Core. Artifact Transfer receives a public key.
export async function signGrant(claims, privateKey) {
  if (typeof privateKey === 'string') privateKey = await crypto.subtle.importKey('jwk', JSON.parse(privateKey), 'Ed25519', false, ['sign']);
  const encoded = encode(encoder.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign('Ed25519', privateKey, encoder.encode(encoded));
  return `${encoded}.${encode(new Uint8Array(signature))}`;
}

export async function verifyGrant(token, publicKey, expected, now = Math.floor(Date.now() / 1000)) {
  try {
    if (typeof publicKey === 'string') publicKey = await crypto.subtle.importKey('jwk', JSON.parse(publicKey), 'Ed25519', false, ['verify']);
    const [encoded, signature, extra] = token.split('.');
    if (!encoded || !signature || extra || token.length > 8192) return null;
    if (!await crypto.subtle.verify('Ed25519', publicKey, decode(signature), encoder.encode(encoded))) return null;
    const claims = JSON.parse(decoder.decode(decode(encoded)));
    if (!claims || claims.version !== 1 || claims.issuer !== expected.issuer || claims.keyId !== expected.keyId ||
      claims.audience !== expected.audience || claims.action !== expected.action || claims.resource !== expected.resource ||
      typeof claims.subject !== 'string' || !claims.subject || typeof claims.org !== 'string' || !claims.org ||
      typeof claims.requestId !== 'string' || !claims.requestId || !Number.isSafeInteger(claims.expiry) ||
      claims.expiry <= now) return null;
    return claims;
  } catch {
    return null;
  }
}
