import crypto from 'crypto';

// Amazon SNS posts to our HTTPS endpoint. Each message is signed by AWS: we check the signature with
// AWS's certificate before trusting it, so nobody else can post fake bounce or complaint reports.
// https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html

export type SnsMessage = {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation' | string;
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

// Only AWS's own SNS hosts may serve the certificate or the confirmation link
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

export const isSnsUrl = (value: unknown, pathEnd = '') => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && SNS_HOST.test(url.hostname) && url.pathname.endsWith(pathEnd);
  } catch {
    return false;
  }
};

/** The text AWS signed: chosen fields as "Name\nvalue\n", in this order. */
export function stringToSign(m: SnsMessage): string {
  const fields = m.Type === 'Notification'
    ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
    : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return fields
    .filter((f) => (m as any)[f] !== undefined && (m as any)[f] !== null)
    .map((f) => `${f}\n${(m as any)[f]}\n`)
    .join('');
}

const certificates = new Map<string, string>(); // SigningCertURL -> PEM

async function certificate(url: string, download: (url: string) => Promise<string>): Promise<string> {
  const cached = certificates.get(url);
  if (cached) return cached;
  const pem = await download(url);
  if (!pem.includes('BEGIN CERTIFICATE')) throw new Error('the signing certificate is not a PEM certificate');
  certificates.set(url, pem);
  return pem;
}

const fetchText = async (url: string) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
};

/** True when the message really comes from AWS SNS. `download` is replaceable for tests. */
export async function verifySnsMessage(m: SnsMessage, download: (url: string) => Promise<string> = fetchText): Promise<boolean> {
  if (!m || typeof m !== 'object' || !m.Signature || !m.Type) return false;
  const algorithm = m.SignatureVersion === '2' ? 'RSA-SHA256' : m.SignatureVersion === '1' ? 'RSA-SHA1' : null;
  if (!algorithm || !isSnsUrl(m.SigningCertURL, '.pem')) return false;
  try {
    const pem = await certificate(m.SigningCertURL, download);
    return crypto.createVerify(algorithm).update(stringToSign(m), 'utf8').verify(pem, m.Signature, 'base64');
  } catch {
    return false;
  }
}

/** Accept the subscription (SNS sends this once, when the endpoint is subscribed to the topic). */
export async function confirmSnsSubscription(m: SnsMessage): Promise<void> {
  if (!isSnsUrl(m.SubscribeURL)) throw new Error('the confirmation link is not an AWS SNS address');
  await fetchText(String(m.SubscribeURL));
}
