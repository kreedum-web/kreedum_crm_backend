// Ticket types and library categories (admin-managed lists).
const mongoose = require('mongoose');
const categories = require('../models/Category');
const { Ticket } = require('../models/Ticket');
const Resource = require('../models/Resource');
const { ApiError } = require('../utils/ApiError');

const { Category } = categories;
// Which collection uses each group (to count/block deletes).
const USED_BY = { ticket_type: [Ticket, 'type'], library: [Resource, 'category'] };

async function countUses(group, key) {
  const [Model, field] = USED_BY[group];
  return Model.countDocuments({ [field]: key });
}

// GET /api/categories?group=ticket_type|library   (everyone)
async function listCategories(req, res) {
  const { group } = req.valid;
  const items = await categories.list(group);
  const out = [];
  for (const c of items) out.push({ ...c.toPublic(), uses: req.user.role === 'admin' ? await countUses(group, c.key) : undefined });
  res.json({ success: true, categories: out });
}

// POST /api/categories   { group, name }   (admin)
async function createCategory(req, res) {
  const { group, name } = req.valid;
  const existing = await categories.resolve(group, name);
  if (existing) throw new ApiError(409, `"${existing.name}" already exists`);
  const c = await categories.resolve(group, name, req.user._id);
  res.status(201).json({ success: true, category: c.toPublic() });
}

async function byId(id) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid id');
  const c = await Category.findById(id);
  if (!c) throw new ApiError(404, 'Not found');
  return c;
}

// PATCH /api/categories/:id   { name }   (admin) – items keep working (they store the key)
async function renameCategory(req, res) {
  const c = await byId(req.params.id);
  const clash = await categories.resolve(c.group, req.valid.name);
  if (clash && String(clash._id) !== String(c._id)) throw new ApiError(409, `"${clash.name}" already exists`);
  c.name = req.valid.name;
  await c.save();
  res.json({ success: true, category: c.toPublic() });
}

// DELETE /api/categories/:id   (admin) – not built-in ones, not while in use
async function deleteCategory(req, res) {
  const c = await byId(req.params.id);
  if (c.builtin) throw new ApiError(400, `"${c.name}" is built in and can't be deleted (you can rename it)`);
  const uses = await countUses(c.group, c.key);
  if (uses > 0) throw new ApiError(400, `${uses} item(s) use "${c.name}". Change them first.`);
  await Category.findByIdAndDelete(c._id);
  res.json({ success: true, message: `${c.name} removed` });
}

module.exports = { listCategories, createCategory, renameCategory, deleteCategory };
