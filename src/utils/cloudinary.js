// Photos go straight from the phone to Cloudinary (faster, and our server never
// handles big image files). The server only creates a short-lived "signature"
// that proves the upload is allowed, then checks the returned link is ours.
const cloudinary = require('cloudinary').v2;
const { env } = require('../config/env');
const { ApiError } = require('./ApiError');

const cfg = env.cloudinary;
const isConfigured = () => Boolean(cfg.cloudName && cfg.apiKey && cfg.apiSecret);

// Data the app needs to upload one photo into `folder`.
function signUpload(folder) {
  if (!isConfigured()) throw new ApiError(503, 'Photo upload is not configured on the server');
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder: `${cfg.folder}/${folder}`, timestamp };
  const signature = cloudinary.utils.api_sign_request(params, cfg.apiSecret);
  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${cfg.cloudName}/image/upload`,
    cloudName: cfg.cloudName,
    apiKey: cfg.apiKey,
    folder: params.folder,
    timestamp,
    signature,
  };
}

// Make sure a photo link really points at OUR Cloudinary account.
function assertOurPhoto(url) {
  if (!isConfigured()) return; // not set up yet (local testing): accept any https link
  if (!url.startsWith(`https://res.cloudinary.com/${cfg.cloudName}/`)) {
    throw new ApiError(400, 'Photo must be uploaded through the app');
  }
}

module.exports = { signUpload, assertOurPhoto, isConfigured };
