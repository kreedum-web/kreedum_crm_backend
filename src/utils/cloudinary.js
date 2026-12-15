// Photos go straight from the phone to Cloudinary (faster, and our server never
// handles big image files). The server only creates a short-lived "signature"
// that proves the upload is allowed, then checks the returned link is ours.
const cloudinary = require('cloudinary').v2;
const { env } = require('../config/env');
const { ApiError } = require('./ApiError');

const cfg = env.cloudinary;
const isConfigured = () => Boolean(cfg.cloudName && cfg.apiKey && cfg.apiSecret);

// Data the app needs to upload one photo into `folder`.
// `maxSize`: Cloudinary resizes the photo on arrival (longest side, in pixels)
// and compresses it, which saves a lot of storage on the free plan.
// The app must send `transformation` exactly as given, because it is part of the signature.
// `authenticated`: the file is stored PROTECTED. Its normal link doesn't work; it
// can only be opened through a signed, short-lived link the server creates.
// `resourceType: 'video'`: audio files (voice notes). Cloudinary stores audio as "video".
function signUpload(folder, { maxSize, authenticated, resourceType = 'image' } = {}) {
  if (!isConfigured()) throw new ApiError(503, 'Photo upload is not configured on the server');
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder: `${cfg.folder}/${folder}`, timestamp };
  if (maxSize) params.transformation = `c_limit,w_${maxSize},h_${maxSize}/q_auto:eco`;
  if (authenticated) params.type = 'authenticated';
  const signature = cloudinary.utils.api_sign_request(params, cfg.apiSecret);
  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`,
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    folder: params.folder,
    transformation: params.transformation,
    type: params.type, // the app must send this exactly as given (it's part of the signature)
    timestamp,
    signature,
  };
}

// 'https://res.cloudinary.com/demo/image/upload/v1712345/crm/attendance/2026-12/abc.jpg'
//   -> 'crm/attendance/2026-12/abc'   (the id Cloudinary needs to delete a photo)
function publicIdFromUrl(url) {
  const m = /\/upload\/(?:[^/]+\/)*?v\d+\/(.+?)(\.[a-z0-9]+)?$/i.exec(url || '') || /\/upload\/(.+?)(\.[a-z0-9]+)?$/i.exec(url || '');
  return m ? m[1] : null;
}

// Deletes photos by their links. Returns how many Cloudinary reported deleted.
// Cloudinary accepts at most 100 ids per call.
// Works for photos/PDFs (".../image/upload/...") and voice notes (".../video/upload/...").
async function deletePhotos(urls) {
  if (!isConfigured()) return 0;
  cloudinary.config({ cloud_name: cfg.cloudName, api_key: cfg.apiKey, api_secret: cfg.apiSecret });
  let deleted = 0;
  for (const resourceType of ['image', 'video']) {
    const ids = [...new Set(urls.filter(Boolean)
      .filter((u) => (resourceType === 'video') === u.includes('/video/upload/'))
      .map(publicIdFromUrl).filter(Boolean))];
    for (let i = 0; i < ids.length; i += 100) {
      const res = await cloudinary.api.delete_resources(ids.slice(i, i + 100), { resource_type: resourceType });
      deleted += Object.values(res.deleted || {}).filter((v) => v === 'deleted' || v === 'not_found').length;
    }
  }
  return deleted;
}

// Make sure a photo link really points at OUR Cloudinary account.
function assertOurPhoto(url) {
  if (!isConfigured()) return; // not set up yet (local testing): accept any https link
  if (!url.startsWith(`https://res.cloudinary.com/${cfg.cloudName}/`)) {
    throw new ApiError(400, 'Photo must be uploaded through the app');
  }
}

// ---- Protected government ID photos --------------------------------------

// 'https://res.cloudinary.com/x/image/authenticated/s--abc--/v123/crm/govid/u1/id.jpg'
//   -> { publicId: 'crm/govid/u1/id', format: 'jpg' }
function parseProtectedUrl(url) {
  const m = /\/image\/authenticated\/(?:s--[^/]+--\/)?(?:[^/]+\/)*?v\d+\/(.+)\.([a-z0-9]+)(?:\?.*)?$/i.exec(url || '');
  return m ? { publicId: m[1], format: m[2].toLowerCase() } : null;
}

// Checks a government ID photo link: our account, protected, in that person's folder.
function checkGovIdPhoto(url, userId) {
  const parsed = parseProtectedUrl(url);
  if (!parsed) throw new ApiError(400, 'ID photo must be uploaded through the app');
  if (isConfigured()) {
    if (!url.startsWith(`https://res.cloudinary.com/${cfg.cloudName}/image/authenticated/`)) {
      throw new ApiError(400, 'ID photo must be uploaded through the app');
    }
    if (!parsed.publicId.startsWith(`${cfg.folder}/govid/${userId}/`)) throw new ApiError(400, 'ID photo belongs to someone else');
  }
  return parsed;
}

// A link to view a protected photo that stops working after [minutes].
function protectedViewUrl(publicId, format, minutes = 15) {
  if (!isConfigured()) throw new ApiError(503, 'Photo storage is not configured on the server');
  cloudinary.config({ cloud_name: cfg.cloudName, api_key: cfg.apiKey, api_secret: cfg.apiSecret });
  return cloudinary.utils.private_download_url(publicId, format, {
    type: 'authenticated',
    expires_at: Math.floor(Date.now() / 1000) + minutes * 60,
  });
}

module.exports = { parseProtectedUrl, checkGovIdPhoto, protectedViewUrl, signUpload, assertOurPhoto, isConfigured, publicIdFromUrl, deletePhotos };
