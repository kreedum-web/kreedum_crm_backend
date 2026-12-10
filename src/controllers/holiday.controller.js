// Company holidays: everyone can see them, only admin adds/removes.
const mongoose = require('mongoose');
const Holiday = require('../models/Holiday');
const { ApiError } = require('../utils/ApiError');

// GET /api/holidays?year=2026
async function list(req, res) {
  const year = req.valid.year || String(new Date().getFullYear());
  const holidays = await Holiday.find({ date: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } }).sort({ date: 1 });
  res.json({ success: true, year, holidays: holidays.map((h) => ({ id: h._id, date: h.date, name: h.name })) });
}

// POST /api/holidays   { date, name }
async function create(req, res) {
  if (await Holiday.findOne({ date: req.valid.date })) throw new ApiError(409, 'A holiday already exists on this date');
  const h = await Holiday.create({ ...req.valid, createdBy: req.user._id });
  res.status(201).json({ success: true, holiday: { id: h._id, date: h.date, name: h.name } });
}

// DELETE /api/holidays/:id
async function remove(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid id');
  const h = await Holiday.findByIdAndDelete(req.params.id);
  if (!h) throw new ApiError(404, 'Holiday not found');
  res.json({ success: true, message: `${h.name} removed` });
}

module.exports = { list, create, remove };
