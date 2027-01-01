import { isSnsUrl, SnsMessageVerifier } from '../../../packages/core-api/src/modules/email';
import { snsSigner } from '../../support/sns-messages';
import { visitSubscribeUrl } from '../../../packages/core-api/src/modules/email/email-events-routes';
import { insideUnitOfWork } from '../../support/unit-of-work';
import { TEST_TUNING } from '../../support/system-config';

describe('SNS message verifier', () => {
  it('accepts a notification and a subscription confirmation signed with the certificate at an SNS URL, under SHA256 and SHA1', async () => {
    const signer = snsSigner();
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate: signer.fetchCertificate });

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
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate });

    await expect(insideUnitOfWork(() => verifier.verify(signer.sign({ Type: 'Notification', Message: '{}' }))))
      .rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', what: 'sns.fetchCertificate' });
    expect(fetchCertificate).not.toHaveBeenCalled();
  });

  it('refuses a message whose signed fields were changed after signing', async () => {
    const signer = snsSigner();
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate: signer.fetchCertificate });
    const message = signer.sign({ Type: 'Notification', Message: '{"eventType":"Delivery"}' });

    const results = await Promise.all([
      verifier.verify({ ...message, Message: '{"eventType":"Complaint"}' }),
      verifier.verify({ ...message, TopicArn: 'arn:aws:sns:us-east-2:999999999999:someone-else' }),
      verifier.verify({ ...message, Subject: 'added later' }),
    ]);

    expect(results).toEqual([false, false, false]);
  });

  it('refuses a message signed by a key other than the certificate\'s', async () => {
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate: snsSigner().fetchCertificate });

    expect(await verifier.verify(snsSigner().sign({ Type: 'Notification' }))).toBe(false);
  });

  it('refuses a certificate URL that is not https on an SNS host, without fetching it', async () => {
    const signer = snsSigner();
    const fetchCertificate = jest.fn(signer.fetchCertificate);
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate });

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
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, fetchCertificate: signer.fetchCertificate, now: () => now });

    const results = await Promise.all([
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: '2026-10-22T11:05:00.000Z' })),
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: '2026-10-22T10:59:59.000Z' })),
      verifier.verify(signer.sign({ Type: 'Notification', Timestamp: 'not a time' })),
    ]);

    expect(results).toEqual([true, false, false]);
  });

  it('fetches each certificate once, and again after a failed fetch', async () => {
    const signer = snsSigner();
    const fetchCertificate = jest.fn<Promise<string>, [string]>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(signer.certificate);
    const verifier = new SnsMessageVerifier({ maxAgeMs: TEST_TUNING.email.noticeMaxAgeMs, now: () => new Date(), fetchCertificate });

    const first = await verifier.verify(signer.sign({ Type: 'Notification' }));
    const second = await verifier.verify(signer.sign({ Type: 'Notification' }));
    const third = await verifier.verify(signer.sign({ Type: 'Notification' }));

    expect([first, second, third]).toEqual([false, true, true]);
    expect(fetchCertificate).toHaveBeenCalledTimes(2);
  });

  it('treats only https URLs on sns.<region>.amazonaws.com as SNS URLs', () => {
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription')).toBe(true);
    expect(isSnsUrl('https://sqs.eu-west-1.amazonaws.com/')).toBe(false);
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/cert.pem', '.pem')).toBe(true);
    expect(isSnsUrl('https://sns.eu-west-1.amazonaws.com/cert', '.pem')).toBe(false);
  });
});

describe('SNS subscription confirmation', () => {
  const subscribeUrl = 'https://sns.us-east-2.amazonaws.com/?Action=ConfirmSubscription&Token=abc';

  it('refuses to visit the subscribe URL inside a unit of work before the fetch starts (#3005), and visits it once outside one', async () => {
    const fetchUrl = jest.fn<Promise<Response>, Parameters<typeof fetch>>(() => Promise.resolve(new Response(null, { status: 200 })));

    await expect(insideUnitOfWork(() => visitSubscribeUrl(subscribeUrl, fetchUrl)))
      .rejects.toMatchObject({ code: 'OUTBOUND_CALL_IN_UNIT_OF_WORK', what: 'sns.confirmSubscription' });
    expect(fetchUrl).not.toHaveBeenCalled();

    await visitSubscribeUrl(subscribeUrl, fetchUrl);
    expect(fetchUrl.mock.calls.map(([url]) => url)).toEqual([subscribeUrl]);
  });

  it('fails a confirmation SNS answers with an error status', async () => {
    await expect(visitSubscribeUrl(subscribeUrl, () => Promise.resolve(new Response(null, { status: 403 })))).rejects.toThrow(/answered 403/);
  });
});
