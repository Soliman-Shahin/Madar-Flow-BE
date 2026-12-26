import { Request, Response } from 'express';

const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * Android reads this to let the app open https links of this host. The SHA-256 certificate
 * fingerprints are public; they come from the environment so test keys can be removed and the
 * Play signing key added without a code change.
 */
export const showAssetLinks = (_req: Request, res: Response) => {
  const fingerprints = (process.env.ANDROID_APP_LINK_SHA256 || '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => FINGERPRINT.test(value));
  if (!fingerprints.length) {
    res.status(404).json({ message: 'Not found' });
    return;
  }
  res.json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.orbitmadar.madarflow',
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
};
