// Departments list and the shared library (quick links, images, PDFs).
const mongoose = require('mongoose');
const { Department, ensureDefaults } = require('../models/Department');
const Resource = require('../models/Resource');
const User = require('../models/User');
const { ApiError } = require('../utils/ApiError');
const { assertOurPhoto, deletePhotos } = require('../utils/cloudinary');
const categories = require('../models/Category');

const byId = async (Model, id, what) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const doc = await Model.findById(id);
  if (!doc) throw new ApiError(404, `${what} not found`);
  return doc;
};

// ---- Departments ----------------------------------------------------------

// GET /api/departments   (everyone; used by the employee form)
async function listDepartments(_req, res) {
  await ensureDefaults();
  const deps = await Department.find({}).sort({ name: 1 });
  // How many active people in each (helps the admin before deleting one).
  const users = await User.find({ status: 'active' });
  const count = (name) => users.filter((u) => u.department === name).length;
  res.json({ success: true, departments: deps.map((d) => ({ ...d.toPublic(), people: count(d.name) })) });
}

// POST /api/departments   { name }   (admin)
async function createDepartment(req, res) {
  await ensureDefaults();
  if (await Department.findOne({ key: req.valid.name.toLowerCase() })) throw new ApiError(409, 'This department already exists');
  const dep = await Department.create({ name: req.valid.name, createdBy: req.user._id });
  res.status(201).json({ success: true, department: dep.toPublic() });
}

// PATCH /api/departments/:id   { name }   (admin) – also renames it on everyone in it
async function renameDepartment(req, res) {
  const dep = await byId(Department, req.params.id, 'Department');
  const clash = await Department.findOne({ key: req.valid.name.toLowerCase() });
  if (clash && String(clash._id) !== String(dep._id)) throw new ApiError(409, 'Another department has this name');
  const oldName = dep.name;
  dep.name = req.valid.name;
  await dep.save();
  const people = await User.find({ department: oldName });
  for (const u of people) {
    u.department = dep.name;
    await u.save();
  }
  res.json({ success: true, department: dep.toPublic(), moved: people.length });
}

// DELETE /api/departments/:id   (admin) – only if nobody active is in it
async function deleteDepartment(req, res) {
  const dep = await byId(Department, req.params.id, 'Department');
  const inUse = await User.countDocuments({ department: dep.name, status: 'active' });
  if (inUse > 0) throw new ApiError(400, `${inUse} employee(s) are in ${dep.name}. Move them to another department first.`);
  await Department.findByIdAndDelete(dep._id);
  res.json({ success: true, message: `${dep.name} removed` });
}

// ---- Library: quick links, images, PDFs ------------------------------------

// GET /api/resources?kind=link|image|pdf   (everyone)
async function listResources(req, res) {
  const filter = {};
  if (req.valid.kind) filter.kind = req.valid.kind;
  if (req.valid.category) filter.category = req.valid.category; // e.g. 'qr_code' for the QR codes page
  const items = await Resource.find(filter).sort({ title: 1 });
  res.json({ success: true, resources: items.map((r) => r.toPublic()) });
}

// POST /api/resources   { kind, title, url, note? }   (admin)
async function createResource(req, res) {
  const { kind, url } = req.valid;
  if (kind === 'link' && !/^https?:\/\//i.test(url)) throw new ApiError(400, 'Link must start with http:// or https://');
  if (kind !== 'link') assertOurPhoto(url); // images/PDFs must be uploaded through the app
  // Picked from the list, or typed as a new one (created here).
  const cat = await categories.resolve('library', req.valid.category || 'other', req.user._id);
  const r = await Resource.create({ ...req.valid, category: cat.key, createdBy: req.user._id });
  res.status(201).json({ success: true, resource: r.toPublic() });
}

// PATCH /api/resources/:id   (admin)
async function updateResource(req, res) {
  const r = await byId(Resource, req.params.id, 'Item');
  if (req.valid.url && r.kind !== 'link') throw new ApiError(400, 'To change a file, delete it and upload a new one');
  const { category, ...rest } = req.valid;
  Object.assign(r, rest);
  if (category) r.category = (await categories.resolve('library', category, req.user._id)).key;
  await r.save();
  res.json({ success: true, resource: r.toPublic() });
}

// DELETE /api/resources/:id   (admin) – also deletes the file from Cloudinary
async function deleteResource(req, res) {
  const r = await byId(Resource, req.params.id, 'Item');
  if (r.kind !== 'link') {
    try {
      await deletePhotos([r.url]);
    } catch (err) {
      console.error('Could not delete library file from Cloudinary:', err.message);
    }
  }
  await Resource.findByIdAndDelete(r._id);
  res.json({ success: true, message: `${r.title} removed` });
}

module.exports = {
  listDepartments, createDepartment, renameDepartment, deleteDepartment,
  listResources, createResource, updateResource, deleteResource,
};
