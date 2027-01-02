import { isSnsUrl, SnsMessageVerifier } from '../../../packages/core-api/src/modules/email';
import { snsSigner } from '../../support/sns-messages';
import { fetchSnsCertificate, visitSubscribeUrl } from '../../../packages/core-api/src/modules/email/sns-requests';
import { insideUnitOfWork } from '../../support/unit-of-work';
import { TEST_TUNING } from '../../support/system-config';

const VERIFIER_TUNING = { maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, failedFetchKeptMs: TEST_TUNING.email.failedCertificateKeptMs };

describe('SNS message verifier', () => {
  it('accepts a notification and a subscription confirmation signed with the certificate at an SNS URL, under SHA256 and SHA1', async () => {
    const signer = snsSigner();
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate: signer.fetchCertificate });

    const results = await Promise.all([
      verifier.verify(signer.sign({ Type: 'Notification', Message: '{"eventType":"Delivery"}' })),
      verifier.verify(signer.sign({ Type: 'Notification', Subject: 'Amazon SES Email Event Notification', SignatureVersion: '1' })),
      verifier.verify(signer.sign({
        Type: 'SubscriptionConfirmation',
        SubscribeURL: 'https://sns.us-east-2.amazonaws.com/?Action=ConfirmSubscription&Token=abc',
        Token: 'abc',
      })),
    ]);

    expect(results).toEqual([true, true, true]);
  });

  it('refuses to fetch a certificate inside a unit of work (#3005), as a defect rather than a bad signature', async () => {
    const signer = snsSigner();
    const fetchCertificate = jest.fn(signer.fetchCertificate);
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate });

    await expect(insideUnitOfWork(() => verifier.verify(signer.sign({ Type: 'Notification', Message: '{}' }))))
      .rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', message: expect.stringContaining('(sns.fetchCertificate)') as unknown });
    expect(fetchCertificate).not.toHaveBeenCalled();
  });

  it('refuses a message whose signed fields were changed after signing', async () => {
    const signer = snsSigner();
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate: signer.fetchCertificate });
    const message = signer.sign({ Type: 'Notification', Message: '{"eventType":"Delivery"}' });

    const results = await Promise.all([
      verifier.verify({ ...message, Message: '{"eventType":"Complaint"}' }),
      verifier.verify({ ...message, TopicArn: 'arn:aws:sns:us-east-2:999999999999:someone-else' }),
      verifier.verify({ ...message, Subject: 'added later' }),
    ]);

    expect(results).toEqual([false, false, false]);
  });

  it('refuses a message signed by a key other than the certificate\'s', async () => {
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate: snsSigner().fetchCertificate });

    expect(await verifier.verify(snsSigner().sign({ Type: 'Notification' }))).toBe(false);
  });

  it('refuses a certificate URL that is not https on an SNS host, without fetching it', async () => {
    const signer = snsSigner();
    const fetchCertificate = jest.fn(signer.fetchCertificate);
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate });

    const results = await Promise.all([
      'https://evil.example.com/cert.pem',
      'http://sns.us-east-2.amazonaws.com/cert.pem',
      'https://sns.us-east-2.amazonaws.com.evil.example.com/cert.pem',
      'https://sns.us-east-2.amazonaws.com:8443/cert.pem',
      'https://sns.us-east-2.amazonaws.com/cert.txt',
      'not a url',
      // An SNS host, but not the one SNS signs this topic's messages from.
      'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-test.pem',
      'https://sns.us-east-2.amazonaws.com/anything-else.pem',
    ].map((SigningCertURL) => verifier.verify(signer.sign({ Type: 'Notification', SigningCertURL }))));

    expect(results).toEqual(Array(8).fill(false));
    expect(fetchCertificate).not.toHaveBeenCalled();
  });

  it('refuses a genuinely signed message more than an hour old, as a replay rather than an SNS retry', async () => {
    const signer = snsSigner();
    const now = new Date('2026-10-22T12:00:00.000Z');
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, fetchCertificate: signer.fetchCertificate, now: () => now });

    const results = await Promise.all([
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: '2026-10-22T11:05:00.000Z' })),
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: '2026-10-22T10:59:59.000Z' })),
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: 'not a time' })),
    ]);

    expect(results).toEqual([true, false, false]);
  });

  it('fetches each certificate once, and after a failed fetch refuses with no new one until the kept time is over', async () => {
    const signer = snsSigner();
    let now = new Date('2026-10-22T12:00:00.000Z');
    const message = signer.sign({ Type: 'Notification', Timestamp: now.toISOString() });
    const fetchCertificate = jest.fn<Promise<string>, [string]>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(signer.certificate);
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => now, fetchCertificate });

    const failed = await verifier.verify(message);
    now = new Date(now.getTime() + VERIFIER_TUNING.failedFetchKeptMs - 1);
    const withinKeptTime = await verifier.verify(message);
    expect([failed, withinKeptTime]).toEqual([false, false]);
    expect(fetchCertificate).toHaveBeenCalledTimes(1);

    now = new Date(now.getTime() + 1);
    const fetchedAgain = await verifier.verify(message);
    const keptCertificate = await verifier.verify(message);
    expect([fetchedAgain, keptCertificate]).toEqual([true, true]);
    expect(fetchCertificate).toHaveBeenCalledTimes(2);
  });

  it('remembers a failed fetch for its own address only, so one missing certificate never refuses a message signed with another', async () => {
    const signer = snsSigner();
    const missing = 'https://sns.us-east-2.amazonaws.com/SimpleNotificationService-missing.pem';
    const fetchCertificate = jest.fn((url: string) => (url === missing ? Promise.reject(new Error('404')) : signer.fetchCertificate(url)));
    const verifier = new SnsMessageVerifier({ ...VERIFIER_TUNING, now: () => new Date(), fetchCertificate });

    expect(await verifier.verify(signer.sign({ Type: 'Notification', SigningCertURL: missing }))).toBe(false);
    expect(await verifier.verify(signer.sign({ Type: 'Notification' }))).toBe(true);
  });

  it('treats only https URLs on sns.<region>.amazonaws.com as SNS URLs', () => {
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription')).toBe(true);
    expect(isSnsUrl('https://sqs.eu-west-1.amazonaws.com/')).toBe(false);
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/cert.pem', '.pem')).toBe(true);
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/cert', '.pem')).toBe(false);
  });
});

/** Three retries with waits short enough for a test. */
const CALL = { retryWaitsMs: [1, 1, 1], timeoutMs: 1_000 };

describe('SNS subscription confirmation', () => {
  const subscribeUrl = 'https://sns.us-east-2.amazonaws.com/?Action=ConfirmSubscription&Token=abc';

  it('refuses to visit the subscribe URL inside a unit of work before the fetch starts (#3005), and visits it once outside one', async () => {
    const fetchUrl = jest.fn<Promise<Response>, Parameters<typeof fetch>>(() => Promise.resolve(new Response(null, { status: 200 })));

    await expect(insideUnitOfWork(() => visitSubscribeUrl(subscribeUrl, CALL, fetchUrl)))
      .rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', message: expect.stringContaining('(sns.confirmSubscription)') as unknown });
    expect(fetchUrl).not.toHaveBeenCalled();

    await visitSubscribeUrl(subscribeUrl, CALL, fetchUrl);
    expect(fetchUrl.mock.calls.map(([url]) => url)).toEqual([subscribeUrl]);
  });

  it('fails a confirmation SNS refuses on its first try, naming the try and the status', async () => {
    const fetchUrl = jest.fn(() => Promise.resolve(new Response(null, { status: 403 })));

    await expect(visitSubscribeUrl(subscribeUrl, CALL, fetchUrl)).rejects.toThrow(/failed on try 1: .* answered 403/);
    expect(fetchUrl).toHaveBeenCalledTimes(1);
  });

  it('makes a confirmation again after a 503 or a dropped connection, and stops once SNS answers', async () => {
    const fetchUrl = jest.fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValue(new Response(null, { status: 200 }));

    await visitSubscribeUrl(subscribeUrl, CALL, fetchUrl);

    expect(fetchUrl).toHaveBeenCalledTimes(3);
  });

  it('gives up once every wait is spent, naming the last try', async () => {
    const fetchUrl = jest.fn(() => Promise.resolve(new Response(null, { status: 503 })));

    await expect(visitSubscribeUrl(subscribeUrl, CALL, fetchUrl)).rejects.toThrow(/failed on try 4: .* answered 503/);
    expect(fetchUrl).toHaveBeenCalledTimes(4);
  });
});

describe('SNS certificate fetch', () => {
  const url = 'https://sns.us-east-2.amazonaws.com/cert.pem';

  it('answers the certificate\'s text, trying again after a 500', async () => {
    const fetchUrl = jest.fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValue(new Response('the certificate'));

    await expect(fetchSnsCertificate(url, CALL, fetchUrl)).resolves.toBe('the certificate');
    expect(fetchUrl).toHaveBeenCalledTimes(2);
  });

  it('makes a fetch that timed out once only', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const fetchUrl = jest.fn(() => Promise.reject(timeout));

    await expect(fetchSnsCertificate(url, CALL, fetchUrl)).rejects.toThrow(/failed on try 1: .* did not answer/);
    expect(fetchUrl).toHaveBeenCalledTimes(1);
  });
});
