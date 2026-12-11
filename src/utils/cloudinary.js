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
function signUpload(folder, { maxSize } = {}) {
  if (!isConfigured()) throw new ApiError(503, 'Photo upload is not configured on the server');
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder: `${cfg.folder}/${folder}`, timestamp };
  if (maxSize) params.transformation = `c_limit,w_${maxSize},h_${maxSize}/q_auto:eco`;
  const signature = cloudinary.utils.api_sign_request(params, cfg.apiSecret);
  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${cfg.cloudName}/image/upload`,
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    folder: params.folder,
    transformation: params.transformation,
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
async function deletePhotos(urls) {
  if (!isConfigured()) return 0;
  cloudinary.config({ cloud_name: cfg.cloudName, api_key: cfg.apiKey, api_secret: cfg.apiSecret });
  const ids = [...new Set(urls.map(publicIdFromUrl).filter(Boolean))];
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const res = await cloudinary.api.delete_resources(ids.slice(i, i + 100));
    deleted += Object.values(res.deleted || {}).filter((v) => v === 'deleted' || v === 'not_found').length;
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

module.exports = { signUpload, assertOurPhoto, isConfigured, publicIdFromUrl, deletePhotos };
