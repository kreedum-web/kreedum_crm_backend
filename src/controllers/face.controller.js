// Face registration (employee) and approval (admin).
//
// How it works:
// 1. The app takes 3 selfies. On the phone, ML Kit finds the face and a small
//    model (MobileFaceNet) turns each into an "embedding" (a list of numbers).
// 2. The app uploads one selfie to Cloudinary and sends us the embeddings + photo link.
// 3. We store the average embedding as "pending". The admin checks the photo
//    and approves it. Only then can the person check in.
const mongoose = require('mongoose');
const User = require('../models/User');
const { ApiError } = require('../utils/ApiError');
const { averageEmbedding } = require('../utils/face');
const { signUpload, assertOurPhoto } = require('../utils/cloudinary');
const { localParts } = require('../utils/time');
const { notify, notifyAdmins } = require('../services/notify');

// GET /api/uploads/signature?purpose=face|attendance|ticket|profile
async function uploadSignature(req, res) {
  const PURPOSES = ['face', 'attendance', 'ticket', 'profile', 'document', 'library', 'library_doc', 'govid', 'voice'];
  const purpose = PURPOSES.includes(req.query.purpose) ? req.query.purpose : 'attendance';
  if (purpose.startsWith('library') && req.user.role !== 'admin') throw new ApiError(403, 'Only admin can add to the library');
  // Government ID photos go in the person's own folder; admin may upload for an employee (?for=<id>).
  let govIdOwner = req.user._id;
  if (purpose === 'govid' && req.query.for && req.user.role === 'admin') {
    if (!mongoose.isValidObjectId(req.query.for)) throw new ApiError(400, 'Invalid id');
    govIdOwner = req.query.for;
  }
  const month = localParts(new Date(), 'Asia/Kolkata').date.slice(0, 7);
  const folders = {
    face: `faces/${req.user._id}`,
    attendance: `attendance/${month}`,
    ticket: `tickets/${month}`,
    profile: `profiles/${req.user._id}`,
    document: `tickets/${month}`, // PDFs attached to tickets
    library: 'library',
    library_doc: 'library',
    govid: `govid/${govIdOwner}`,
    voice: `voice/${month}`, // voice notes on tickets (deleted 7 days after they're heard)
  };
  // Cloudinary shrinks the photo as it arrives, so we store ~50-100 KB instead of
  // ~300 KB. Selfies don't need to be bigger than 600 px; ticket photos keep more detail.
  // PDFs (document, library_doc) are stored as they are: no resizing.
  const sizes = { face: 600, attendance: 600, profile: 400, ticket: 1280, library: 1600, govid: 1600 };
  res.json({
    success: true,
    // ID photos are stored protected: no public link, admin views them through short-lived links.
    upload: signUpload(folders[purpose], {
      maxSize: sizes[purpose],
      authenticated: purpose === 'govid',
      resourceType: purpose === 'voice' ? 'video' : 'image',
    }),
  });
}

// POST /api/me/face   { embeddings: [[...], [...], [...]], photoUrl, govIdPhoto?: { url, idType } }
// The government ID photo is optional here: the admin sees whether it's there and decides.
// If one is already saved, it is kept (it can never be replaced).
async function registerMyFace(req, res) {
  const { embeddings, photoUrl, govIdPhoto } = req.valid;
  assertOurPhoto(photoUrl);

  const user = await User.findById(req.user._id);
  if (user.face?.status === 'approved') {
    throw new ApiError(400, 'Your face is already registered. Ask admin to reset it if you need to register again.');
  }
  if (govIdPhoto && !user.govIdPhoto?.publicId) {
    const { attachGovIdPhoto } = require('./employee.controller');
    attachGovIdPhoto(user, govIdPhoto, user._id);
  }

  user.face = {
    status: 'pending',
    embedding: averageEmbedding(embeddings),
    photoUrl,
    registeredAt: new Date(),
  };
  await user.save();
  await notifyAdmins({
    type: 'face_pending',
    title: 'Face registration to approve',
    body: `${user.name} registered their face${user.govIdPhoto?.publicId ? ' and ID photo' : ' (no ID photo)'}. Check and approve.`,
    data: { screen: 'employee', employeeId: user._id },
  });
  res.json({ success: true, message: 'Face registered. Waiting for admin approval.', user: user.toPublic() });
}

async function findUserOr404(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const user = await User.findById(id);
  if (!user) throw new ApiError(404, 'Employee not found');
  return user;
}

// GET /api/employees/requests/faces   (admin)
async function pendingFaces(_req, res) {
  const users = await User.find({ 'face.status': 'pending' }).sort({ 'face.registeredAt': 1 });
  res.json({ success: true, count: users.length, employees: users.map((u) => u.toPublic()) });
}

// POST /api/employees/:id/face/approve   (admin)
async function approveFace(req, res) {
  const user = await findUserOr404(req.params.id);
  if (user.face?.status !== 'pending') throw new ApiError(400, 'No face registration waiting for approval');
  user.face.status = 'approved';
  user.face.decidedAt = new Date();
  user.face.rejectedReason = undefined;
  await user.save();
  await notify(user._id, { type: 'face_decided', title: 'Face approved', body: 'You can now check in with your face.', data: { screen: 'home' } });
  res.json({ success: true, message: `${user.name}'s face approved. They can now check in.`, employee: user.toPublic() });
}

// POST /api/employees/:id/face/reject   { reason? }   (admin)
async function rejectFace(req, res) {
  const user = await findUserOr404(req.params.id);
  if (user.face?.status !== 'pending') throw new ApiError(400, 'No face registration waiting for approval');
  user.face = { status: 'rejected', rejectedReason: req.valid.reason || 'Photo not clear, please register again', decidedAt: new Date() };
  await user.save();
  await notify(user._id, { type: 'face_decided', title: 'Face registration rejected', body: `${user.face.rejectedReason}. Please register again.`, data: { screen: 'face' } });
  res.json({ success: true, message: 'Face rejected. The employee can register again.', employee: user.toPublic() });
}

// POST /api/employees/:id/face/reset   (admin) – e.g. new look, bad registration
async function resetFace(req, res) {
  const user = await findUserOr404(req.params.id);
  user.face = { status: 'none' };
  await user.save();
  res.json({ success: true, message: 'Face reset. The employee must register again.', employee: user.toPublic() });
}

module.exports = { uploadSignature, registerMyFace, pendingFaces, approveFace, rejectFace, resetFace };
